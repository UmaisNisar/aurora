import type { DriveEstimate, LatLon } from '../types/index.ts';
import { M0 } from '../method/m0.ts';

const EARTH_RADIUS_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "3 h 10 min", "45 min", "2 h". Minutes are rounded to the nearest whole minute. */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

/** §10.1 Phase 1: straight-line km × 1.25 detour / 75 km/h. Labelled as an estimate, never a route. */
export function straightLineDrive(origin: LatLon, site: LatLon): DriveEstimate {
  const distanceKm = haversineKm(origin, site);
  const minutes = Math.round(((distanceKm * M0.straightLine.detour) / M0.straightLine.kmh) * 60);
  const shown = Math.max(5, Math.round(minutes / 5) * 5);
  return {
    minutes,
    method: 'straight-line',
    label: `≈${formatDuration(shown)} (straight-line estimate, not a route)`,
    distanceKm: Math.round(distanceKm * 10) / 10,
  };
}

/**
 * Nearest point of the 0.05° grid (about 5 km); only this leaves the device, and only when the user
 * turns on road drive times (architecture §7). The worker accepts exactly these points (apps/worker parseCell).
 */
export function roundToCell(p: LatLon, cellDeg: number = M0.cellDeg): LatLon {
  const c = (v: number) => Math.round(Math.round(v / cellDeg) * cellDeg * 1e6) / 1e6 + 0; // + 0 turns -0 into 0
  return { lat: c(p.lat), lon: c(p.lon) };
}
