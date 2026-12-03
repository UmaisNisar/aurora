// Where to look: the bearing toward the geomagnetic north pole, and the elevation of the expected lower edge of the
// aurora from the kpReq-v0 table (§4.2) plus the viewing geometry of §4.4 (a 110 km lower border, seen at a 5°
// horizon from 6.7° of latitude away). Approximations, stated in the UI: a dipole pole, magnetic-latitude degrees
// treated as great-circle degrees along the meridian.
import { M0 } from '../method/m0.ts';
import { mltPenalty, slotMlt } from '../visibility/kpReq.ts';
import type { LatLon } from '../types/index.ts';

/** IGRF-14 dipole (geomagnetic) north pole, epoch 2025.0: about 80.8° N, 72.6° W. Moves ~0.1°/year. */
export const GEOMAGNETIC_NORTH_POLE: LatLon = { lat: 80.8, lon: -72.6 };
const R_KM = 6371;
const LOWER_BORDER_KM = 110;
const TABLE_HORIZON_DEG = 5; // the table's "seen as low as" is read as seen at the default 5° horizon (§4.1)
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Initial great-circle bearing, degrees clockwise from true north, 0–360. */
export function bearingDeg(from: LatLon, to: LatLon): number {
  const φ1 = rad(from.lat);
  const φ2 = rad(to.lat);
  const Δλ = rad(to.lon - from.lon);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Elevation (degrees) of a point at `heightKm` that lies `arcDeg` of great circle away from the observer. */
export function elevationAt(arcDeg: number, heightKm = LOWER_BORDER_KM): number {
  const θ = rad(arcDeg);
  return deg(Math.atan2(Math.cos(θ) - R_KM / (R_KM + heightKm), Math.sin(θ)));
}

/** Arc (degrees) at which the lower border sits at `elevDeg` (bisection on the monotone elevationAt). */
export function reachDeg(elevDeg: number, heightKm = LOWER_BORDER_KM): number {
  let lo = 0.001;
  let hi = 30;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (elevationAt(mid, heightKm) > elevDeg) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** table(Kp) + δ: the magnetic latitude where aurora at that Kp reaches the (5°) horizon. null outside Kp 3–9. */
export function visibleLatitude(kp: number, delta: number = M0.delta): number | null {
  const t = M0.kpTable;
  if (kp < t[0]![0] || kp > t[t.length - 1]![0]) return null;
  for (let i = 0; i < t.length - 1; i++) {
    const [k0, m0] = t[i]!;
    const [k1, m1] = t[i + 1]!;
    if (kp >= k0 && kp <= k1) return m0 + ((kp - k0) / (k1 - k0)) * (m1 - m0) + delta;
  }
  return null;
}

export interface LookInput {
  site: LatLon & { mlat: number | null; horizonDeg: number; mltOffsetH?: number | null };
  /** Median forecast Kp for the slot; null when the data has none. */
  kp: number | null;
  /** Slot midpoint (epoch ms), for the MLT term: the oval sits farther north away from magnetic midnight. */
  atMs: number;
}

export type Look =
  | { kind: 'number'; azimuthDeg: number; elevationDeg: number; belowHorizon: boolean }
  | { kind: 'overhead'; azimuthDeg: number }
  | { kind: 'unknown'; azimuthDeg: number; reason: string };

export function whereToLook({ site, kp, atMs }: LookInput): Look {
  const azimuthDeg = bearingDeg(site, GEOMAGNETIC_NORTH_POLE);
  if (site.mlat === null) return { kind: 'unknown', azimuthDeg, reason: 'magnetic latitude not known for this site' };
  if (kp === null) return { kind: 'unknown', azimuthDeg, reason: 'no activity forecast for the window' };
  const effective = kp - mltPenalty(slotMlt({ ...site, mlat: site.mlat, bortleEst: null, openWaterNorth: false }, { utcHoursMid: 0, utcMsMid: atMs, dark: 'fully-dark', moon: 'negligible' }));
  const seen = visibleLatitude(Math.min(effective, 9));
  if (seen === null) return { kind: 'unknown', azimuthDeg, reason: 'expected activity is below the model range' };
  const edgeMlat = seen + reachDeg(TABLE_HORIZON_DEG);
  const arc = edgeMlat - site.mlat;
  if (arc <= 0) return { kind: 'overhead', azimuthDeg };
  const elevationDeg = elevationAt(arc);
  return { kind: 'number', azimuthDeg, elevationDeg, belowHorizon: elevationDeg < site.horizonDeg };
}

const POINTS = ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'];
export const compassWord = (azimuthDeg: number) => POINTS[Math.round((((azimuthDeg % 360) + 360) % 360) / 22.5) % 16]!;
