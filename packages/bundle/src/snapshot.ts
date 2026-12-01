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
 * space: SWPC + GFZ (every 10 min).  sky: Open-Meteo GEM/GFS forecast + its run metadata (hourly).
 * ens: the ECMWF ensemble + its run metadata (only when a new run is published).  clim1–clim3: ERA5 sky
 * climatology, one year each, oldest first (daily).
 */
export type SectionId = 'space' | 'sky' | 'ens' | 'clim1' | 'clim2' | 'clim3';
export const SECTION_IDS: readonly SectionId[] = ['space', 'sky', 'ens', 'clim1', 'clim2', 'clim3'];
export const CLIM_SECTIONS = ['clim1', 'clim2', 'clim3'] as const satisfies readonly SectionId[];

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
  sections: Record<SectionId, { fetchedAt: string | null; entries: { key: string; retrievedAt: string; status: number }[]; failures: FetchFailure[] } | null>;
  routing: 'ors' | 'unavailable';
  openMeteoCostToday: number;
}
