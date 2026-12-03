// One compact §11.1 record per (site, standard window, lead): what the engine said, site-only. No user,
// no origin, no coordinates, no why/risk text. Numbers are rounded to 4 decimals; nothing is recomputed.
import type { Bundle, DriveEstimate, Site, SiteEvaluation, TripPrefs } from '../../packages/core/src/types/index.ts';
import { M0, arrivalMs } from '../../packages/core/src/index.ts';
import { TIME_ZONE, type DuePair } from './due.mjs';

const MIN = 60_000;

/** "At the site": no drive, so the forecast is for the place, not for any trip to it. */
export const AT_SITE: DriveEstimate = { minutes: 0, method: 'straight-line', label: 'at the site', distanceKm: 0 };

/**
 * Prefs that make the engine's search window the standard window. The engine starts searching at
 * arrival (departure + buffer) + dark adaptation (window/index.ts), so departure is moved back by that
 * (25 min in m0); without it, W1 would be scored from 21:25. The origin is the site itself and is never logged.
 */
export function siteOnlyPrefs(site: Site, pair: DuePair): TripPrefs {
  const departure = Date.parse(pair.windowStart) - arrivalMs(0, AT_SITE.minutes) - M0.darkAdaptMin * MIN;
  return {
    origin: { lat: site.lat, lon: site.lon }, originLabel: 'site', maxDriveMin: 480, minState: 'possible', minPct: null, minWindowMin: 0,
    earliestDeparture: new Date(departure).toISOString(), latestLocalHour: pair.windowId === 'W1' ? 0 : 3, timeZone: TIME_ZONE,
  };
}

export interface FetchFailureNote { section: string; reason: string }

/**
 * 2: adds `siteSetVersion` (the live catalog the bundle was built for; null for a catalog without one) and a per-slot
 * `dark` flag.
 */
export const RECORD_SCHEMA = 2;

const r4 = (x: number | null) => (x === null || !Number.isFinite(x) ? x : Math.round(x * 1e4) / 1e4);

export function toRecord(ev: SiteEvaluation, bundle: Bundle, pair: DuePair, ctx: { loggedAt: string; referenceNow: string; siteSetVersion: string | null; fetchFailures: FetchFailureNote[] }) {
  const prov = new Map(bundle.provenance.map((p) => [p.id, p]));
  const from = Date.parse(pair.windowStart);
  const to = Date.parse(pair.windowEnd);
  return {
    schema: RECORD_SCHEMA,
    loggedAt: ctx.loggedAt,
    siteSetVersion: ctx.siteSetVersion,
    referenceNow: ctx.referenceNow,
    bundleIssuedAt: bundle.issuedAt,
    methodVersion: ev.methodVersion,
    policyVersion: ev.policyVersion,
    siteId: ev.siteId,
    windowId: pair.windowId,
    windowStart: pair.windowStart,
    windowEnd: pair.windowEnd,
    leadTargetH: pair.leadH,
    leadActualMin: Math.round((from - Date.parse(ctx.referenceNow)) / MIN),
    state: ev.state,
    uncappedState: ev.uncappedState ?? null,
    p: r4(ev.p), pLow: r4(ev.pLow), pHigh: r4(ev.pHigh), pEval: r4(ev.pEval),
    evmMinutes: r4(ev.evmMinutes),
    confidence: { level: ev.confidence.level, factors: Object.fromEntries(ev.confidence.factors.map((f) => [f.name, f.score])) },
    caps: ev.caps,
    flags: ev.flags,
    regime: ev.regime,
    window: ev.window,
    // §12.2 component verification: activity weight reaching kpReq, sky weight with a clear slot (null: Can't tell).
    components: ev.components ? { activityReachShare: r4(ev.components.activityReachShare), skyClearShare: r4(ev.components.skyClearShare) } : null,
    provenance: ev.freshness.map((f) => {
      const p = prov.get(f.provenanceId);
      return p
        ? { id: p.id, origin: p.origin, retrievedAt: p.retrievedAt, issuedAt: p.issuedAt, status: f.status }
        : { id: f.provenanceId, origin: bundle.mode, retrievedAt: null, issuedAt: f.component === 'bundle' ? bundle.issuedAt : null, status: f.status };
    }),
    // Component numbers the engine exposes per 30-min slot inside the standard window. `dark` is the engine's own
    // darkness class (it computes kpReq only for slots that are not 'not-dark'), so verification never has to infer
    // darkness from kpReq, which is also null in a Can't-tell evaluation.
    slots: ev.slots.filter((s) => Date.parse(s.time) >= from && Date.parse(s.time) < to).map((s) => ({
      time: s.time, dark: s.dark !== 'not-dark', kpReq: s.kpReq, kpMedian: r4(s.kpMedian), kpMin: r4(s.kpMin), kpMax: r4(s.kpMax), ceffByModel: s.ceffByModel, visibility: r4(s.visibility),
    })),
    fetchFailures: ctx.fetchFailures,
  };
}

export type LogRecord = ReturnType<typeof toRecord>;
