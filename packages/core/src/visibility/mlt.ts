// Magnetic local time of a site (§4.1). AACGM-v2 MLT itself needs the AACGM transform, which only the Python
// pipeline has, so the pipeline stores a per-site offset from local apparent solar time (`mltOffsetH`,
// pipelines/aacgm/add_mlat.py) and this adds it back. Against aacgmv2 the result is within about ±0.3 h
// (mlt-fixture.json); the residual comes from the dipole geometry and is the same for every site.

const DAY_MS = 86_400_000;

/** Equation of time (apparent minus mean solar time) in hours, Spencer (1971). Mirrors eot_hours in add_mlat.py. */
export function eotHours(atMs: number): number {
  const d = new Date(atMs);
  const startOfYear = Date.UTC(d.getUTCFullYear(), 0, 1);
  const dayOfYear = Math.floor((atMs - startOfYear) / DAY_MS) + 1;
  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (d.getUTCHours() + d.getUTCMinutes() / 60 - 12) / 24);
  const minutes =
    229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  return minutes / 60;
}

const wrap24 = (h: number) => ((h % 24) + 24) % 24;

/** Phase 1 approximation: local mean solar time (UT + lon/15 h). Up to ~0.8 h from AACGM MLT in Ontario. */
export function approxMlt(utcHours: number, lon: number): number {
  return wrap24(utcHours + lon / 15);
}

/**
 * The site's magnetic local time at `atMs`: local apparent solar time plus the site's stored offset. Without an
 * offset (a site the pipeline hasn't processed) it falls back to `approxMlt`.
 */
export function siteMlt(atMs: number, lon: number, mltOffsetH: number | null | undefined): number {
  const utcHours = (((atMs % DAY_MS) + DAY_MS) % DAY_MS) / 3_600_000;
  if (mltOffsetH == null || !Number.isFinite(mltOffsetH)) return approxMlt(utcHours, lon);
  return wrap24(utcHours + lon / 15 + eotHours(atMs) + mltOffsetH);
}
