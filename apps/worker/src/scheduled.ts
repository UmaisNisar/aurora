import { sectionInfo, shardPoints, type FetchFailure, type SectionId } from '../../../packages/bundle/src/snapshot.ts';
import { decodeSnapshot, encodeSnapshot, readFrame, toRawSnapshot, type RawSnapshot, type RawSnapshotEntry } from '../../../packages/bundle/src/snapshot-codec.ts';
import { fetchEntry } from './fetcher.ts';
import { isoNoMs, sitesHash, snapKey, utcDay, type Deps, type Kv, type SnapMeta } from './types.ts';

/**
 * Open-Meteo's free tier allows 10,000 weighted calls a day. Expected per point shard of 31 sites (requests.ts
 * OM_COST_PER_POINT): sky 24 runs × 31 × 1.4 (sky + trip variables) ≈ 1,042, ens ≈ 4 new ECMWF runs × 158.1 = 632,
 * clim 3 years × 31 = 93, so ≈ 1,767 a shard: ≈ 3,534 a day at 62 sites (2 shards) and ≈ 5,301 at 93 (3 shards).
 * 5,500 is the hard stop (55% of the free tier).
 */
export const OM_DAILY_BUDGET = 5_500;
/**
 * Open-Meteo allows 600 weighted calls a minute. Each cron minute runs at most one Open-Meteo section (sectionsDue;
 * a bootstrap runs only in an idle slot, or on the space tick at 93 sites, which costs 0), so a section run is a minute's spend. The largest is one
 * ensemble shard, ≈ 158; a run that would pass this is refused ("minute limit") rather than risk the 600.
 */
export const OM_MINUTE_MAX = 500;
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

/** Open-Meteo sections on the cloud cron, by minute. Shard 1 keeps :05 (sky) and :25 (ens). */
const CLOUD_AT_MINUTE: Partial<Record<number, SectionId>> = { 5: 'sky', 15: 'sky2', 25: 'ens', 35: 'ens2', 45: 'sky3', 55: 'ens3' };
const CLOUD_MINUTES = Object.keys(CLOUD_AT_MINUTE).map(Number).sort((a, b) => a - b);
const idleCloudMinutes = (active: readonly SectionId[]) => CLOUD_MINUTES.filter((m) => !active.includes(CLOUD_AT_MINUTE[m]!));
/** ERA5 has no cron of its own: the hour picks the year (03/04/05 UTC = clim1/2/3), the minute the shard (climMinutes). */
const CLIM_HOURS = [3, 4, 5];
/**
 * The minute of each clim shard: the last idle cloud slots (62 sites: :45, :55; 31: :55). At 93 sites no cloud slot is
 * idle, so ERA5 takes the place of space at :10/:20/:30 of its three hours: still one section per invocation.
 */
function climMinutes(active: readonly SectionId[]): number[] {
  const shards = active.filter((s) => { const i = sectionInfo(s); return i.kind === 'clim' && i.year === 0; }).length;
  const idle = idleCloudMinutes(active);
  return idle.length >= shards ? idle.slice(idle.length - shards) : [10, 20, 30].slice(0, shards);
}
/** The clim section due at this minute, if any. */
function climDue(at: Date, active: readonly SectionId[]): SectionId | undefined {
  const year = CLIM_HOURS.indexOf(at.getUTCHours());
  const shard = year < 0 ? -1 : climMinutes(active).indexOf(at.getUTCMinutes());
  return shard < 0 ? undefined : active.find((s) => { const i = sectionInfo(s); return i.kind === 'clim' && i.year === year && i.shard === shard; });
}
/**
 * The crons in wrangler.jsonc (3 of the account's 5). They never fire in the same minute, so each invocation does one
 * section, or (alerts, minutes 2-59/10) the activity-only alert tick in alerts.ts, which index.ts dispatches by cron. Slots exist for MAX_SHARDS shards; a slot whose shard the catalog does not use does nothing.
 */
export const CRONS = { space: '*/10 * * * *', cloud: '5,15,25,35,45,55 * * * *', alerts: '2-59/10 * * * *' } as const;

/**
 * Which of the catalog's `active` sections a cron invocation runs, from its scheduled time (always a whole minute):
 * space on the 10-minute cron; sky shards at :05/:15/:45 and ens shards at :25/:35/:55 of each hour; ERA5 year y at
 * hour 03+y UTC, in cloud slots the catalog leaves idle (climMinutes). One section per invocation, each its own KV value, because Workers Free
 * allows 10 ms of CPU per invocation and CPU grows with every byte a run moves, including a previous value it reads
 * back and rewrites (2026-11-30). A section with no usable snapshot (first deploy, a lost value, a shard added to the
 * catalog or with changed points) is a bootstrap candidate, run only on a bootstrap tick (bootstrapTick).
 */
export function sectionsDue(at: Date, present: ReadonlySet<SectionId>, active: readonly SectionId[]): { scheduled: SectionId[]; bootstrap: SectionId[] } {
  const m = at.getUTCMinutes();
  const slot = climDue(at, active) ?? (m % 10 === 0 ? 'space' : CLOUD_AT_MINUTE[m]);
  const scheduled = slot && active.includes(slot) ? [slot] : [];
  // Clim shards first: sky, ens and space also come round at their own slot within the hour, clim only once a day.
  const absent = bootstrapTick(at, active) ? active.filter((s) => !present.has(s) && !scheduled.includes(s)) : [];
  return { scheduled, bootstrap: [...absent.filter((s) => sectionInfo(s).kind === 'clim'), ...absent.filter((s) => sectionInfo(s).kind !== 'clim')] };
}

/**
 * Whether this invocation may bootstrap one absent section. A space tick plus a bootstrap measured 11–19 ms of CPU on
 * Cloudflare (2026-12-03), over the 10 ms of Workers Free, while one section costs ~6 ms and an idle slot ~0. So
 * bootstraps run only in IDLE invocations: cloud-cron minutes whose slot section the catalog does not use (at 62
 * sites :45 and :55; at 31 also :15 and :35). Sky and ens are fetched in full at their own slot anyway, so in
 * practice only clim shards wait for a bootstrap. A catalog with no idle cloud slot (93 sites) falls back to the space
 * tick, and those runs exceed 10 ms of CPU: that is the price of 93 sites. A slot ERA5 is due in is not idle.
 */
export function bootstrapTick(at: Date, active: readonly SectionId[]): boolean {
  const m = at.getUTCMinutes();
  if (climDue(at, active)) return false;
  const idle = idleCloudMinutes(active);
  return idle.includes(m) || (m % 10 === 0 && idle.length === 0);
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
export function buildMeta(s: { fetchedAt: string; entries: readonly { key: string; retrievedAt: string; status: number }[]; failures: readonly FetchFailure[] }, run: number | null = null, points: string | null = null): SnapMeta {
  const meta: SnapMeta = {
    v: 1,
    at: s.fetchedAt,
    e: s.entries.map((e) => [e.key, e.retrievedAt, e.status]),
    f: s.failures.map((f) => [f.key, f.reason.slice(0, REASON_MAX)]),
    nf: s.failures.length,
    ...(run === null ? {} : { r: run }),
    ...(points === null ? {} : { p: points }),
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
      if (runCost + spec.estimatedCost > OM_MINUTE_MAX) {
        failures.push({ key: spec.key, reason: 'minute limit', at: isoNoMs(deps.now()) });
        return;
      }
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
 * The cron handler. KV writes a day (Free allows 1,000; drive times are budgeted separately), for S point shards:
 *   snapshots   space 144 + sky 24·S + clim 3·S + ens ≈ 4·S (a new ECMWF run ~6-hourly; ≤ 24·S while its fetch fails)
 *   om:cost     a reservation before each Open-Meteo-spending run, and a settle write only if the actual cost differs
 *               from the estimate: ≤ 2 × (24 + 3 + 4)·S, or ≤ 2 × (24 + 3 + 24)·S while an ens fetch keeps failing
 *   attempt:*   only while a bootstrap keeps failing: at most one per bootstrap tick, ≤ 48 at 62 sites (2 idle
 *               slots an hour), ≤ 96 at 31 (4), ≤ 144 at 93 (no idle slot: space ticks)
 *   A rebuilt catalog that moves a shard's points re-bootstraps that shard's sections once (≤ 5 per shard).
 *   S = 2 (62 sites): snapshots 206 (≤ 246) + om:cost 62–124 (≤ 204) → typical 268–330; worst with attempts ≤ 498.
 *   S = 3 (93 sites): snapshots 237 (≤ 297) + om:cost 93–186 (≤ 306) → typical 330–423; worst with attempts ≤ 747.
 * (scheduled.test.ts recomputes these from sectionsDue; the alert cron's own writes are counted in alerts.ts.) An
 * idle run with nothing to bootstrap writes nothing. At most one section runs per invocation (bootstrapTick), and the
 * estimated Open-Meteo cost is recorded before the calls, so a run killed mid-way still counts its spend. Only a
 * bootstrap tick reads every section's head; other runs read only their own section's.
 */
/**
 * The cron's worst-case KV writes a day for S point shards, as itemised above: 498 at S = 2 (62 sites), 747 at S = 3.
 * Attempt keys: one per bootstrap tick, i.e. per idle cloud slot (6 cloud slots an hour minus sky + ens per shard), or
 * every space tick when no slot is idle.
 */
const idleSlotsPerHour = (shards: number) => Math.max(0, 6 - 2 * shards);
export const cronKvWritesWorst = (shards: number) =>
  144 + (24 + 3 + 24) * shards + 2 * (24 + 3 + 24) * shards + (idleSlotsPerHour(shards) > 0 ? 24 * idleSlotsPerHour(shards) : 144);

export async function runScheduled(kv: Kv, deps: Deps, at: Date): Promise<void> {
  const tRun = Date.now();
  const active = deps.sections;
  const headed = bootstrapTick(at, active) ? active : sectionsDue(at, new Set(active), active).scheduled;
  if (headed.length === 0) return;
  const heads = await Promise.all(headed.map((s) => kv.getWithMetadata<SnapMeta>(snapKey(s), 'stream')));
  const headsMs = Date.now() - tRun;
  const stored = new Map(headed.map((s, i) => [s, heads[i]!.value]));
  const metaOf = (s: SectionId) => heads[headed.indexOf(s)]!.metadata;
  // A point shard stored for other points than the catalog's (a rebuilt catalog, or a value from before the hash was
  // kept) counts as absent: bootstrapped on the next bootstrap tick, fetched in full at its own slot (ens without the
  // "same run" skip), and its old entries are never kept, so no batch for the old points survives a failed fetch.
  const hashOf = (s: SectionId) => (s === 'space' ? null : sitesHash(shardPoints(deps.points, sectionInfo(s).shard)));
  const usable = (s: SectionId) => {
    const m = metaOf(s);
    return stored.get(s) !== null && (hashOf(s) === null || (m?.v === 1 && m.p === hashOf(s)));
  };
  const { scheduled, bootstrap } = sectionsDue(at, new Set(headed.filter(usable)), active);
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

  for (const s of headed) {
    const stream = stored.get(s)!;
    if (!due.includes(s)) {
      await stream?.cancel();
      continue;
    }
    const t0 = Date.now();
    let parsed: Promise<RawSnapshot | null> | undefined;
    const keep = usable(s);
    const prev = () =>
      (parsed ??= stream && keep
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
      const { snapshot, runCost, skipped } = await runSection(s, at, prev, spent, deps, reserve, { exists: keep, run: m?.v === 1 ? m.r : undefined });
      spent += runCost;
      counted = true;
      if (!snapshot) {
        deps.log(JSON.stringify({ section: s, wallMs: Date.now() - t0, skipped })); // no new ensemble run: nothing written
      } else {
        const body = encodeSnapshot(snapshot); // bodies copied as bytes: never decoded, escaped or parsed
        const run = sectionInfo(s).kind === 'ens' ? runInit(snapshot.entries.find((e) => e.key === ENSEMBLE_META_KEY)) : null;
        await kv.put(snapKey(s), body, { metadata: buildMeta(snapshot, run, hashOf(s)) });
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
