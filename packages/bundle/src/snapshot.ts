// Contract between the scheduled fetcher (apps/worker, or the Node CLI) and the bundle builder
// (which runs on the phone, in Node and in tests). Owned by the coordinator; propose changes, don't
// make them silently.
//
// Why raw snapshots and not a server-built bundle: building a bundle takes far more CPU than the
// 10 ms a Cloudflare Workers Free invocation allows (measured 2026-11-30: ~2.4 s in Node before
// optimisation). Fetching and storing provider responses verbatim costs almost no CPU, keeps exact
// provenance, and lets the same pure builder that makes recorded/replay bundles make the live one.

import type { RawResponse } from '@aurora/providers';

/**
 * Each section is refreshed on its own, so no cron run reads back or rewrites data it did not fetch.
 * space: SWPC + GFZ (every 10 min). Every Open-Meteo section is split into point shards of at most SHARD_SIZE
 * forecast sites, in catalog order, one shard per section (Workers Free CPU grows with the bytes a run moves;
 * 31 points is the size whose CPU was measured):
 *   sky, sky2, sky3: GEM/GFS forecast + its run metadata (hourly);
 *   ens, ens2, ens3: the ECMWF ensemble + its run metadata (only when a new run is published);
 *   clim1, clim1b, clim1c … clim3c: ERA5 sky climatology, one year each (1 = oldest), daily.
 * Shard 1 keeps the ids from before sharding, so values already stored stay valid.
 */
export type SectionId = 'space' | 'sky' | 'sky2' | 'sky3' | 'ens' | 'ens2' | 'ens3' | `clim${1 | 2 | 3}${'' | 'b' | 'c'}`;
export const SHARD_SIZE = 31;
/** The cron schedule has a slot for this many shards (93 sites); a larger catalog is refused, not silently cut. */
export const MAX_SHARDS = 3;
const CLIM_SUFFIX = ['', 'b', 'c'] as const;
const CLIM_YEARS = 3;

export interface SectionInfo {
  kind: 'space' | 'sky' | 'ens' | 'clim';
  /** 0-based point shard (0 for space). */
  shard: number;
  /** clim: 0-based ERA5 year, oldest first; 0 otherwise. */
  year: number;
}

/** Shards a catalog of `sites` forecast sites needs. Throws past MAX_SHARDS. */
export function shardCount(sites: number): number {
  const n = Math.max(1, Math.ceil(sites / SHARD_SIZE));
  if (n > MAX_SHARDS) throw new Error(`${sites} forecast sites need ${n} point shards; the schedule has ${MAX_SHARDS}`);
  return n;
}

/** The sections a catalog of `sites` forecast sites uses: space, then sky, ens and clim shards. */
export function sectionIdsFor(sites: number): SectionId[] {
  const k = Array.from({ length: shardCount(sites) }, (_, i) => i);
  const nth = (base: string, i: number) => (i === 0 ? base : `${base}${i + 1}`);
  return [
    'space',
    ...k.map((i) => nth('sky', i)), ...k.map((i) => nth('ens', i)),
    ...Array.from({ length: CLIM_YEARS }, (_, y) => k.map((i) => `clim${y + 1}${CLIM_SUFFIX[i]}`)).flat(),
  ] as SectionId[];
}

/** Every section id any catalog can use. */
export const ALL_SECTION_IDS: readonly SectionId[] = sectionIdsFor(SHARD_SIZE * MAX_SHARDS);

export function sectionInfo(id: SectionId): SectionInfo {
  if (id === 'space') return { kind: 'space', shard: 0, year: 0 };
  const m = /^(sky|ens)([23]?)$/.exec(id);
  if (m) return { kind: m[1] as 'sky' | 'ens', shard: m[2] ? Number(m[2]) - 1 : 0, year: 0 };
  const c = /^clim([123])([bc]?)$/.exec(id);
  if (!c) throw new Error(`unknown section ${id}`);
  return { kind: 'clim', shard: CLIM_SUFFIX.indexOf(c[2] as (typeof CLIM_SUFFIX)[number]), year: Number(c[1]) - 1 };
}

/** The points of 0-based `shard`: catalog order, SHARD_SIZE per shard. */
export const shardPoints = <T>(points: readonly T[], shard: number): T[] => points.slice(shard * SHARD_SIZE, (shard + 1) * SHARD_SIZE);

/** One provider response, verbatim. `key` is the same stable name RawStore uses ("om-forecast", …). */
export interface SnapshotEntry extends RawResponse {
  key: string;
}

/** A request the fetcher makes. Built by `sectionRequests`, so the URL set lives in one place. */
export interface RequestSpec {
  key: string;
  url: string;
  /** Form-encoded POST body (Open-Meteo multi-location batches). */
  form?: Record<string, string>;
  /** Open-Meteo weighted call cost, for the daily budget guard (0 for non-Open-Meteo). */
  estimatedCost: number;
}

export interface FetchFailure {
  key: string;
  /** Short, provider-level reason: "HTTP 503", "network error", "budget". No secrets, no bodies. */
  reason: string;
  at: string;
}

export interface Snapshot {
  schema: 1;
  section: SectionId;
  /** When this fetch run finished. Freshness never uses this: it uses each entry's retrievedAt. */
  fetchedAt: string;
  /**
   * Latest good response per key. A failed fetch keeps the previous good entry (with its old
   * retrievedAt, so it ages honestly) and records the failure below.
   */
  entries: SnapshotEntry[];
  failures: FetchFailure[];
}

/** GET /v1/status */
export interface ServiceStatus {
  schema: 1;
  now: string;
  /** The sections this server's catalog uses. */
  sections: Partial<Record<SectionId, { fetchedAt: string | null; entries: { key: string; retrievedAt: string; status: number }[]; failures: FetchFailure[] } | null>>;
  routing: 'ors' | 'unavailable';
  openMeteoCostToday: number;
}
