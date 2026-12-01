import type { FetchFailure, SectionId } from '../../../packages/bundle/src/snapshot.ts';
import { decodeSnapshot, encodeSnapshot, readFrame, toRawSnapshot, type RawSnapshot, type RawSnapshotEntry } from '../../../packages/bundle/src/snapshot-codec.ts';
import { fetchEntry } from './fetcher.ts';
import { SECTIONS, isoNoMs, snapKey, utcDay, type Deps, type Kv, type SnapMeta } from './types.ts';

/** Open-Meteo's free tier allows 10,000 weighted calls a day; the plan expects ~1,500, so 3,000 is a hard stop. */
export const OM_DAILY_BUDGET = 3_000;
export const ENSEMBLE_KEY = 'om-ensemble';
export const ENSEMBLE_META_KEY = 'om-meta-ecmwf_ifs025_ensemble';
const META_MAX_BYTES = 1024;
const REASON_MAX = 40;
/** Open-Meteo weighted cost spent today, written once per run that called Open-Meteo. */
export const omCostKey = (day: string) => `om:cost:${day}`;
/** Set before bootstrapping an absent section, so a bootstrap that keeps failing retries at most hourly. */
export const attemptKey = (s: SectionId) => `attempt:${s}`;
const OM_COST_TTL = 2 * 24 * 3600;
const ATTEMPT_TTL = 3600;

/**
 * Data and the companion entries that describe or label it (Open-Meteo run metadata; SWPC's 3-day text, which
 * labels the Kp forecast). A companion is only ever stored next to the data entry fetched in the same run, so
 * it never describes data from another run.
 */
export const RUN_GROUPS: readonly { data: string; metas: readonly string[] }[] = [
  { data: 'om-forecast', metas: ['om-meta-cmc_gem_hrdps', 'om-meta-ncep_hrrr_conus', 'om-meta-ncep_gfs013'] },
  { data: 'om-ensemble', metas: ['om-meta-ecmwf_ifs025_ensemble'] },
  { data: 'swpc-kp-forecast', metas: ['swpc-3day'] },
];

/** One ERA5 year (section) per hour, at minute 35: three years in one value measured 9 ms of CPU, one year 4.5–6.9 ms (2026-12-01). */
const CLIM_AT_HOUR: Partial<Record<number, SectionId>> = { 3: 'clim1', 4: 'clim2', 5: 'clim3' };
/** The three crons in wrangler.jsonc. They never fire in the same minute, so each invocation does one section. */
export const CRONS = { space: '*/10 * * * *', cloud: '5,25 * * * *', clim: '35 3,4,5 * * *' } as const;

/**
 * Which sections a cron invocation runs, from its scheduled time (always a whole minute): space on the 10-minute
 * cron, sky at minute 5 and ens at minute 25 of each hour, clim1/clim2/clim3 at 03:35/04:35/05:35 UTC. One section per
 * invocation, each its own KV value, because Workers Free allows 10 ms of CPU per invocation and CPU grows with
 * every byte a run moves, including a previous value it reads back and rewrites (2026-11-30). A section with no
 * stored snapshot (first deploy, or a lost value) is a bootstrap candidate, started from the space cron only.
 */
export function sectionsDue(at: Date, present: ReadonlySet<SectionId>): { scheduled: SectionId[]; bootstrap: SectionId[] } {
  const m = at.getUTCMinutes();
  const spaceTick = m % 10 === 0;
  const clim = m === 35 ? CLIM_AT_HOUR[at.getUTCHours()] : undefined;
  const scheduled: SectionId[] = spaceTick ? ['space'] : m === 5 ? ['sky'] : m === 25 ? ['ens'] : clim ? [clim] : [];
  return { scheduled, bootstrap: spaceTick ? SECTIONS.filter((s) => !present.has(s) && !scheduled.includes(s)) : [] };
}

/**
 * The entries to store, in request order. Plain keys: the fresh response, else the previous entry. Run metadata
 * follows its data: if the data was refreshed, only fresh metadata (none if its fetch failed, never an older
 * run's); if not (failure, budget, or skipped), the previous metadata, or none.
 */
export function assembleEntries<E extends { key: string }>(keys: readonly string[], fresh: ReadonlyMap<string, E>, prev: readonly E[]): E[] {
  const previous = (k: string) => prev.find((e) => e.key === k);
  return keys.flatMap((k) => {
    const group = RUN_GROUPS.find((g) => g.metas.includes(k));
    if (!group) return fresh.get(k) ?? previous(k) ?? [];
    return (fresh.has(group.data) ? fresh.get(k) : previous(k)) ?? [];
  });
}

/** `last_run_initialisation_time` from an Open-Meteo meta.json entry (≤ 1 KB, the only body decoded), or null when absent or unreadable. */
export function runInit(entry: RawSnapshotEntry | null | undefined): number | null {
  if (!entry) return null;
  try {
    const v = (JSON.parse(new TextDecoder().decode(entry.body)) as { last_run_initialisation_time?: unknown }).last_run_initialisation_time;
    return typeof v === 'number' ? v : null;
  } catch {
    return null;
  }
}

/**
 * The ECMWF ensemble (cost ~158) is fetched only when a new run is published: the freshly fetched meta names a
 * different init time than `storedRun` (the stored ens value's meta, kept in its KV metadata), or there is no
 * stored ens value at all. Without a readable fresh meta there is nothing to compare, so only a missing value
 * triggers a fetch.
 */
export function ensembleNeeded(freshMeta: RawSnapshotEntry | null, storedRun: number | undefined, hasStored: boolean): boolean {
  if (!hasStored) return true;
  const fresh = runInit(freshMeta);
  return fresh !== null && fresh !== storedRun;
}

/** Status summary for KV metadata, trimmed to KV's 1024-byte limit (failure details first, then entries). */
export function buildMeta(s: { fetchedAt: string; entries: readonly { key: string; retrievedAt: string; status: number }[]; failures: readonly FetchFailure[] }, run: number | null = null): SnapMeta {
  const meta: SnapMeta = {
    v: 1,
    at: s.fetchedAt,
    e: s.entries.map((e) => [e.key, e.retrievedAt, e.status]),
    f: s.failures.map((f) => [f.key, f.reason.slice(0, REASON_MAX)]),
    nf: s.failures.length,
    ...(run === null ? {} : { r: run }),
  };
  while (JSON.stringify(meta).length > META_MAX_BYTES && meta.f.length > 0) meta.f.pop();
  while (JSON.stringify(meta).length > META_MAX_BYTES && meta.e.length > 0) meta.e.pop();
  return meta;
}

/**
 * The previous stored value as raw entries: a framed value has only its header parsed (bodies stay bytes); a
 * legacy plain-JSON value (schema 1, stored before the framed format) is converted once. Unreadable → null.
 */
export function readStored(bytes: Uint8Array, section: SectionId): RawSnapshot | null {
  const framed = readFrame(bytes, section);
  if (framed) return framed;
  const legacy = decodeSnapshot(bytes, section);
  return legacy && toRawSnapshot(legacy);
}

/**
 * Fetch one section. A failed request keeps the previous snapshot's entry for that key (old retrievedAt, so it
 * ages honestly) and records a FetchFailure. `prev` is lazy: on the happy path the old value is never read.
 * `reserve` gets the estimated Open-Meteo cost before each batch of calls. For ens, `stored` says whether an ens
 * value exists and which run it holds: with no new run the result is `skipped` with no snapshot (nothing to
 * write), and neither the ensemble nor the stored value is read.
 */
export async function runSection(
  section: SectionId,
  at: Date,
  prev: () => Promise<RawSnapshot | null>,
  omSpentToday: number,
  deps: Deps,
  reserve: (estimate: number) => Promise<void> = async () => {},
  stored: { exists: boolean; run?: number | undefined } = { exists: false },
): Promise<{ snapshot: RawSnapshot | null; runCost: number; skipped?: string }> {
  const specs = deps.sectionRequests(section, isoNoMs(at), deps.points);
  const fresh = new Map<string, RawSnapshotEntry>();
  const failures: FetchFailure[] = [];
  let spent = omSpentToday;
  let runCost = 0;

  const attempt = async (spec: (typeof specs)[number]) => {
    if (spec.estimatedCost > 0) {
      if (spent + spec.estimatedCost > OM_DAILY_BUDGET) {
        failures.push({ key: spec.key, reason: 'budget', at: isoNoMs(deps.now()) });
        return;
      }
      spent += spec.estimatedCost; // reserved before the await, so parallel requests see it
      runCost += spec.estimatedCost;
    }
    const out = await fetchEntry(spec, deps);
    if (!out.ok) {
      failures.push({ key: spec.key, reason: out.reason, at: isoNoMs(deps.now()) });
      return;
    }
    fresh.set(spec.key, out.entry);
    const actual = Number(out.entry.headers['x-ratelimit-cost']);
    if (spec.estimatedCost > 0 && out.entry.headers['x-ratelimit-cost'] !== undefined && Number.isFinite(actual)) {
      spent += actual - spec.estimatedCost;
      runCost += actual - spec.estimatedCost;
    }
  };

  const batch = async (list: typeof specs) => {
    await reserve(list.reduce((sum, r) => sum + r.estimatedCost, 0));
    await Promise.all(list.map(attempt));
  };

  const ensSpec = specs.find((s) => s.key === ENSEMBLE_KEY);
  await batch(specs.filter((s) => s !== ensSpec));
  if (ensSpec) {
    const meta = fresh.get(ENSEMBLE_META_KEY) ?? null;
    if (!ensembleNeeded(meta, stored.run, stored.exists)) return { snapshot: null, runCost, skipped: runInit(meta) === null ? 'no readable meta' : 'same run' };
    await batch([ensSpec]);
  }

  const p = specs.every((s) => fresh.has(s.key)) ? null : await prev();
  const entries = assembleEntries(
    specs.map((s) => s.key),
    fresh,
    p?.entries ?? [],
  );
  return { snapshot: { section, fetchedAt: isoNoMs(deps.now()), entries, failures }, runCost };
}

/**
 * The cron handler. KV writes a day (Free allows 1,000; drive times are budgeted separately):
 *   snapshots   space 144 + sky 24 + clim 3 + ens ≈4 (new ECMWF run ~6-hourly; ≤ 24 while its fetch fails)  ≈ 175 (≤ 195)
 *   om:cost     reserved before + settled after each Open-Meteo-spending run: ≤ 2 × (24 + 3 + 4)          ≤  62 (≤ 102)
 *   attempt:*   only while a bootstrap keeps failing: ≤ 5 sections × 24                                   ≤ 120
 *   typical ≤ 237; worst case ≤ 417.
 * At most one absent section is bootstrapped per run, so no invocation does two sections' work (CPU), and the
 * estimated Open-Meteo cost is recorded before the calls, so a run killed mid-way still counts its spend.
 */
export async function runScheduled(kv: Kv, deps: Deps, at: Date): Promise<void> {
  const tRun = Date.now();
  const heads = await Promise.all(SECTIONS.map((s) => kv.getWithMetadata<SnapMeta>(snapKey(s), 'stream')));
  const headsMs = Date.now() - tRun;
  const stored = new Map(SECTIONS.map((s, i) => [s, heads[i]!.value]));
  const metaOf = (s: SectionId) => heads[SECTIONS.indexOf(s)]!.metadata;
  const { scheduled, bootstrap } = sectionsDue(at, new Set(SECTIONS.filter((s) => stored.get(s) !== null)));
  const due = [...scheduled];
  for (const s of bootstrap) {
    if ((await kv.get(attemptKey(s))) !== null) continue;
    await kv.put(attemptKey(s), isoNoMs(at), { expirationTtl: ATTEMPT_TTL });
    due.push(s);
    break;
  }
  const costKey = omCostKey(utcDay(at));
  let written = Number(await kv.get(costKey)) || 0;
  let spent = written;
  const recordCost = async (v: number) => {
    const rounded = Math.round(v * 10) / 10;
    if (rounded === written) return;
    await kv.put(costKey, String(rounded), { expirationTtl: OM_COST_TTL });
    written = rounded;
  };

  for (const s of SECTIONS) {
    const stream = stored.get(s)!;
    if (!due.includes(s)) {
      await stream?.cancel();
      continue;
    }
    const t0 = Date.now();
    let parsed: Promise<RawSnapshot | null> | undefined;
    const prev = () =>
      (parsed ??= stream
        ? new Response(stream)
            .arrayBuffer()
            .then((b) => readStored(new Uint8Array(b), s))
            .catch(() => null)
        : Promise.resolve(null));
    let counted = false;
    let reserved = 0;
    const reserve = async (estimate: number) => {
      if (estimate <= 0) return;
      reserved += estimate;
      await recordCost(spent + reserved);
    };
    try {
      const m = metaOf(s);
      const { snapshot, runCost, skipped } = await runSection(s, at, prev, spent, deps, reserve, { exists: stream !== null, run: m?.v === 1 ? m.r : undefined });
      spent += runCost;
      counted = true;
      if (!snapshot) {
        deps.log(JSON.stringify({ section: s, wallMs: Date.now() - t0, skipped })); // no new ensemble run: nothing written
      } else {
        const body = encodeSnapshot(snapshot); // bodies copied as bytes: never decoded, escaped or parsed
        const run = s === 'ens' ? runInit(snapshot.entries.find((e) => e.key === ENSEMBLE_META_KEY)) : null;
        await kv.put(snapKey(s), body, { metadata: buildMeta(snapshot, run) });
        deps.log(
          JSON.stringify({ section: s, wallMs: Date.now() - t0, entries: snapshot.entries.length, bytes: body.byteLength, failures: snapshot.failures.length, omCost: runCost }),
        );
      }
    } catch (err) {
      if (!counted) spent += reserved; // calls may have been made before the failure: keep the reservation
      deps.log(JSON.stringify({ section: s, wallMs: Date.now() - t0, error: 'section run failed', name: (err as Error).name }));
    }
    if (!parsed) await stream?.cancel();
  }
  // Settled to the actual cost (x-ratelimit-cost), even when a snapshot write failed: the calls were made.
  await recordCost(spent);
  // Wall time only (timers advance on I/O in Workers), to see where long runs spend it: reading the stored heads, or the rest.
  deps.log(JSON.stringify({ run: 'done', wallMs: Date.now() - tRun, headsMs }));
}
