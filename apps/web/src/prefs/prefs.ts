import { M0, REC_STATE_ORDER, type LatLon, type RecState, type TripPrefs } from '@aurora/core';
import { readJson, writeJson, type KeyValueStore } from '../lib/storage.ts';

/** TripPrefs while the start point may still be unset. Stored on this device only. */
export interface PrefsState extends Omit<TripPrefs, 'origin' | 'originLabel'> {
  origin: LatLon | null;
  originLabel: string | null;
  /** Opt-in: send a ~5 km grid point (never the start point) for road drive times. Off by default. */
  roadDriveTimes: boolean;
}

/** City-centre coordinates (public, rounded to 0.01 degrees). */
export const PRESET_CITIES: readonly { id: string; label: string; origin: LatLon }[] = [
  { id: 'toronto', label: 'Toronto', origin: { lat: 43.65, lon: -79.38 } },
  { id: 'ottawa', label: 'Ottawa', origin: { lat: 45.42, lon: -75.7 } },
  { id: 'hamilton', label: 'Hamilton', origin: { lat: 43.26, lon: -79.87 } },
  { id: 'kitchener', label: 'Kitchener–Waterloo', origin: { lat: 43.45, lon: -80.49 } },
  { id: 'london', label: 'London', origin: { lat: 42.98, lon: -81.25 } },
  { id: 'windsor', label: 'Windsor', origin: { lat: 42.31, lon: -83.04 } },
  { id: 'barrie', label: 'Barrie', origin: { lat: 44.39, lon: -79.69 } },
  { id: 'peterborough', label: 'Peterborough', origin: { lat: 44.3, lon: -78.32 } },
  { id: 'kingston', label: 'Kingston', origin: { lat: 44.23, lon: -76.49 } },
  { id: 'north-bay', label: 'North Bay', origin: { lat: 46.31, lon: -79.46 } },
  { id: 'sudbury', label: 'Greater Sudbury', origin: { lat: 46.49, lon: -80.99 } },
  { id: 'thunder-bay', label: 'Thunder Bay', origin: { lat: 48.38, lon: -89.25 } },
];

export const DRIVE_PRESETS_MIN = [60, 120, 180, 240, 360] as const;
export const WINDOW_PRESETS_MIN = [30, 45, 60, 90] as const;
/** States a user can pick as the highlight/alert bar ("Can't tell" and "Not worth it" make no sense). */
export const MIN_STATE_CHOICES: readonly RecState[] = REC_STATE_ORDER.slice(2);
/** States the current method can produce (m0 switches Strong and Exceptional off until Phase 3). */
export const isStateEnabled = (s: RecState) => M0.enabledStates.includes(s);
export const LATEST_HOUR_CHOICES = [22, 23, 0, 1, 2, 3, 4] as const;

export const DEFAULT_PREFS: PrefsState = {
  origin: null,
  originLabel: null,
  maxDriveMin: 180,
  minState: 'promising', // the highest state m0 can reach, so default prefs can reach Opportunity
  minPct: null,
  minWindowMin: 45,
  earliestDeparture: null,
  latestLocalHour: null,
  timeZone: 'America/Toronto',
  roadDriveTimes: false,
};

const KEY = 'aurora.prefs.v1';

const isNum = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Validates untrusted stored JSON field by field; anything invalid falls back to the default. */
export function parsePrefs(raw: unknown): PrefsState {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_PREFS;
  const r = raw as Record<string, unknown>;
  const o = r.origin as Record<string, unknown> | null | undefined;
  const origin = o && isNum(o.lat, -90, 90) && isNum(o.lon, -180, 180) ? roundOrigin({ lat: o.lat, lon: o.lon }) : null;
  return {
    origin,
    originLabel: origin && typeof r.originLabel === 'string' ? r.originLabel.slice(0, 60) : null,
    maxDriveMin: isNum(r.maxDriveMin, 30, 480) ? r.maxDriveMin : DEFAULT_PREFS.maxDriveMin,
    // A stored Strong/Exceptional (an old default) can never be met while they are switched off: use Promising.
    minState: MIN_STATE_CHOICES.includes(r.minState as RecState) && isStateEnabled(r.minState as RecState) ? (r.minState as RecState) : DEFAULT_PREFS.minState,
    minPct: isNum(r.minPct, 0.05, 0.95) ? r.minPct : null,
    minWindowMin: isNum(r.minWindowMin, 15, 240) ? r.minWindowMin : DEFAULT_PREFS.minWindowMin,
    earliestDeparture: typeof r.earliestDeparture === 'string' && !Number.isNaN(Date.parse(r.earliestDeparture)) ? r.earliestDeparture : null,
    latestLocalHour: isNum(r.latestLocalHour, 0, 23) && Number.isInteger(r.latestLocalHour) ? r.latestLocalHour : null,
    timeZone: DEFAULT_PREFS.timeZone,
    roadDriveTimes: r.roadDriveTimes === true, // only an explicit true switches it on
  };
}

/**
 * Start points are kept at 2 decimal places (~1 km), whatever their source: location, preset or
 * dropped pin (PRODUCT_SPEC sections 4.1 and 7). Precision beyond that is never stored.
 */
export function roundOrigin(p: LatLon): LatLon {
  const r = (x: number) => Math.round(x * 100) / 100 + 0; // + 0 turns -0 into 0
  return { lat: r(p.lat), lon: r(p.lon) };
}

export function loadPrefs(store?: KeyValueStore | null): PrefsState {
  return readJson(KEY, parsePrefs, DEFAULT_PREFS, store);
}

/** Device storage only, start point rounded first. Never sent anywhere. Blocked storage is ignored. */
export function savePrefs(p: PrefsState, store?: KeyValueStore | null): void {
  writeJson(KEY, { ...p, origin: p.origin && roundOrigin(p.origin) }, store);
}

export function toTripPrefs(p: PrefsState): TripPrefs | null {
  if (!p.origin) return null;
  const { roadDriveTimes: _road, ...trip } = p;
  return { ...trip, origin: p.origin, originLabel: p.originLabel ?? 'Start point' };
}
