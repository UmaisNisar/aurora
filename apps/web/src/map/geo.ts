import type { LatLon } from '@aurora/core';

const R_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/**
 * Straight-line radius for a max drive, per FORECASTING_METHODOLOGY section 10.1 (Phase 1):
 * drive minutes = km x 1.25 / 75 km/h x 60, so km = minutes x 75 / (1.25 x 60).
 * Replace with the @aurora/core export once the engine publishes one.
 */
export function straightLineRadiusKm(maxDriveMin: number): number {
  return (maxDriveMin * 75) / (1.25 * 60);
}

/** Closed ring of [lon, lat] points `radiusKm` from `c` on a sphere. */
export function circleRing(c: LatLon, radiusKm: number, steps = 128): [number, number][] {
  const d = radiusKm / R_KM;
  const lat1 = rad(c.lat);
  const lon1 = rad(c.lon);
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const brg = (2 * Math.PI * i) / steps;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
    const lon2 = lon1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    out.push([deg(lon2), deg(lat2)]);
  }
  return out;
}
