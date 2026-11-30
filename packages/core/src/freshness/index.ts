// §11.2 freshness limits, judged against the engine's `now`, by the role an input plays.
import type { Bundle, FreshnessStatus, InputFreshness, Provenance } from '../types/index.ts';
import { M0 } from '../method/m0.ts';
import { formatDuration } from '../geo/index.ts';

export type FreshnessKind = keyof typeof M0.freshness;

const LABEL: Record<FreshnessKind, string> = {
  nowcast: 'Latest activity observation',
  gfz: 'Activity forecast (GFZ ensemble)',
  swpc: 'SWPC 3-day Kp forecast',
  cloud: 'Cloud model run',
  bundle: 'Forecast bundle',
};

/** Clock skew tolerated before a forecast counts as issued after the reference time. */
const SKEW_MIN = 5;

export function freshnessStatus(ageMin: number, kind: FreshnessKind): FreshnessStatus {
  const [soft, hard] = M0.freshness[kind];
  return ageMin > hard ? 'stale' : ageMin > soft ? 'aging' : 'fresh';
}

export const isNonForecastOrigin = (p: Provenance) => p.origin === 'observed' || p.origin === 'reconstructed';

/**
 * Freshness of a provenance used in a forecast or persistence role (`kind`). Every origin is aged
 * against `now`; a missing timestamp is stale. Genuine forecasts (live, recorded, archived-forecast)
 * issued after `now` were not available then and are stale. An archived forecast is aged by its
 * issue time only. Observed/reconstructed data are aged too; when they postdate `now` (a replay) they
 * stay usable, and the engine flags them, adds a risk and caps confidence at Low.
 */
export function judgeProvenance(p: Provenance, kind: FreshnessKind, nowMs: number): InputFreshness {
  const ref = p.origin === 'archived-forecast' ? p.issuedAt : (p.issuedAt ?? p.retrievedAt);
  const base = { provenanceId: p.id, component: p.component };
  if (ref === null) {
    return { ...base, status: 'stale', ageMinutes: null, text: `${LABEL[kind]}: no ${p.origin === 'archived-forecast' ? 'issue' : 'issue or retrieval'} time, so its age is unknown` };
  }
  const age = Math.round((nowMs - Date.parse(ref)) / 60_000);
  if (!Number.isFinite(age)) {
    // An unreadable timestamp must never pass as fresh.
    return { ...base, status: 'stale', ageMinutes: null, text: `${LABEL[kind]}: its time could not be read, so its age is unknown` };
  }
  const basis = !p.issuedAt
    ? 'retrieved (issue time not stated)'
    : p.issuedAtBasis === 'published-header'
      ? 'published (server timestamp; issue time not stated)'
      : 'issued';
  const origin = isNonForecastOrigin(p) ? ` (${p.origin} data, not a forecast)` : '';
  if (age < -SKEW_MIN) {
    if (isNonForecastOrigin(p)) {
      // Replays: hindsight data necessarily postdates the reference time. Say what it is, not how late it was fetched.
      return { ...base, status: 'fresh', ageMinutes: age, text: `${p.provider} ${p.product}: ${p.origin} after the fact (hindsight), standing in for a forecast that was not archived; nobody had it at the reference time` };
    }
    return { ...base, status: 'stale', ageMinutes: age, text: `${LABEL[kind]} ${basis} ${formatDuration(-age)} after the reference time; it was not available then` };
  }
  return { ...base, status: freshnessStatus(Math.max(0, age), kind), ageMinutes: age, text: `${LABEL[kind]}${origin} ${basis} ${formatDuration(Math.max(0, age))} before the reference time` };
}

/** Climatology has no forecast age: it is history by design. */
export function climatologyFreshness(p: Provenance): InputFreshness {
  return { provenanceId: p.id, component: p.component, status: 'fresh', ageMinutes: null, text: `${p.provider} ${p.product}: climatological history; forecast age does not apply` };
}

/** The bundle itself (§11.2): live bundles are aged since issuedAt; recorded/replay are judged per input. */
export function bundleFreshness(b: Bundle, nowMs: number): InputFreshness {
  const provenanceId = `bundle:${b.bundleId}`;
  if (b.mode !== 'live') {
    return { provenanceId, component: 'bundle', status: 'fresh', ageMinutes: null, text: `${b.mode === 'recorded' ? 'Recorded' : 'Replay'} bundle, not live: each input is judged against the reference time` };
  }
  const age = Math.round((nowMs - Date.parse(b.issuedAt)) / 60_000);
  return { provenanceId, component: 'bundle', status: freshnessStatus(Math.max(0, age), 'bundle'), ageMinutes: age, text: `${LABEL.bundle} issued ${formatDuration(Math.max(0, age))} before the reference time` };
}

export const worstFreshness = (xs: FreshnessStatus[]): FreshnessStatus =>
  xs.includes('stale') ? 'stale' : xs.includes('aging') ? 'aging' : 'fresh';
