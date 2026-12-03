import { judgeProvenance, type Bundle, type LatLon, type Site } from '@aurora/core';

/**
 * One leg of an expedition: the start point (or the position when a reroute was taken) to a destination.
 * Aurora never reads GPS during a trip: the position is estimated from the time since departure along the straight
 * line, which is what the straight-line drive estimate assumes anyway. The UI says so.
 */
export interface Leg {
  from: LatLon;
  to: LatLon;
  destId: string;
  /** When the user tapped "Leaving now" (or took a reroute); null until then. */
  startMs: number | null;
  /** Planned drive for this leg, departure to arrival, ms. */
  travelMs: number;
}

/** Assumed departure: the explicit one, else the leave-by time once it has passed, else the start when there is no leave-by. */
export function departedAt(leg: Leg, leaveByMs: number | null, startedMs: number, nowMs: number): number | null {
  if (leg.startMs !== null) return leg.startMs;
  if (leaveByMs === null || leaveByMs <= startedMs) return startedMs;
  return nowMs >= leaveByMs ? leaveByMs : null;
}

export function positionAt(leg: Leg, departed: number | null, nowMs: number): LatLon {
  if (departed === null) return leg.from;
  const f = leg.travelMs <= 0 ? 1 : Math.min(1, Math.max(0, (nowMs - departed) / leg.travelMs));
  return { lat: leg.from.lat + f * (leg.to.lat - leg.from.lat), lon: leg.from.lon + f * (leg.to.lon - leg.from.lon) };
}

/**
 * Temperature and wind at the slot containing `iso`, from site.weather (Phase 5 contract); null when absent.
 * The values come from the GEM/GFS run the sky uses, so they are aged by the engine's own rule for that provenance
 * (judgeProvenance, cloud limits, at the trip clock `nowMs`). Past the hard limit the numbers are withheld (`stale`).
 */
export interface WeatherAt {
  tempC: number | null;
  windKmh: number | null;
  provenanceId: string;
  /** Issue (else retrieval) time of the forecast; null when its provenance is missing. */
  forecastFrom: string | null;
  stale: boolean;
}
export function weatherAt(site: Site, bundle: Pick<Bundle, 'slotStart' | 'slots' | 'slotMinutes' | 'provenance'>, iso: string, nowMs: number): WeatherAt | null {
  const w = (site as { weather?: unknown }).weather as { temperatureC?: unknown; windKmh?: unknown; provenanceId?: unknown } | undefined;
  if (!w || !Array.isArray(w.temperatureC) || !Array.isArray(w.windKmh) || typeof w.provenanceId !== 'string') return null;
  const i = Math.floor((Date.parse(iso) - Date.parse(bundle.slotStart)) / (bundle.slotMinutes * 60_000));
  if (!(i >= 0 && i < bundle.slots)) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const p = bundle.provenance.find((x) => x.id === w.provenanceId);
  const stale = !p || judgeProvenance(p, 'cloud', nowMs).status === 'stale';
  const forecastFrom = p ? p.issuedAt ?? p.retrievedAt : null;
  if (stale) return { tempC: null, windKmh: null, provenanceId: w.provenanceId, forecastFrom, stale };
  return { tempC: num(w.temperatureC[i]), windKmh: num(w.windKmh[i]), provenanceId: w.provenanceId, forecastFrom, stale };
}
