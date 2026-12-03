/**
 * NOAA SWPC OVATION nowcast (ovation_aurora_latest.json, passed through by GET /v1/ovation): the probability of
 * aurora overhead on a 1° grid, [longitude 0–359, latitude −90–90, percent]. It is not a sighting chance: the UI
 * says "Overhead probability from NOAA OVATION, not a sighting chance". Parsed in ovation.worker.ts.
 */
export interface OvationNear {
  observedAt: string;
  forecastAt: string;
  /** Percent at the grid cell nearest the site. */
  here: number;
  /** Highest percent within 8° of latitude to the north (about how far a 110 km aurora can be seen). */
  northMax: number;
}

const NORTH_DEG = 8;

export function ovationNear(raw: unknown, lat: number, lon: number): OvationNear | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const obs = o['Observation Time'];
  const fc = o['Forecast Time'];
  if (typeof obs !== 'string' || typeof fc !== 'string' || Number.isNaN(Date.parse(obs)) || Number.isNaN(Date.parse(fc)) || !Array.isArray(o.coordinates)) return null;
  const glon = ((Math.round(lon) % 360) + 360) % 360;
  const glat = Math.round(lat);
  let here: number | null = null;
  let northMax: number | null = null;
  for (const c of o.coordinates as unknown[]) {
    if (!Array.isArray(c) || c[0] !== glon) continue;
    const [, la, v] = c as [number, unknown, unknown];
    if (typeof la !== 'number' || typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) continue;
    if (la === glat) here = v;
    if (la >= glat && la <= glat + NORTH_DEG) northMax = Math.max(northMax ?? 0, v);
  }
  return here === null || northMax === null ? null : { observedAt: obs, forecastAt: fc, here, northMax };
}
