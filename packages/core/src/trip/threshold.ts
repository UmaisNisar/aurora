// The device's alert threshold (activity-only alerts, owner decision 2026-12-02): the lowest kpReq at magnetic
// midnight among the sites within the user's max drive. An approximation, documented in the UI: a dark, moonless
// sky is assumed (moon and twilight would only raise kpReq), so the alert can fire on a night the moon rules out.
// Sites posted closed at night or needing a permit are left out, as for reroutes (methodology §15.14).
import { M0 } from '../method/m0.ts';
import { straightLineDrive } from '../geo/index.ts';
import { kpReqV0, lightPollutionTerm, skyPenalty } from '../visibility/kpReq.ts';
import type { DriveEstimate, LatLon, Site } from '../types/index.ts';

/** kpReq for one site at magnetic midnight (mltPenalty 0) in a fully dark, moonless sky; null when out of reach. */
export function kpReqAtMagneticMidnight(site: Site): number | null {
  if (site.mlat === null) return null;
  const base = kpReqV0.base(site.mlat, M0.delta).kp;
  if (base === null) return null;
  const facts = { mlat: site.mlat, lon: site.lon, bortleEst: site.bortleEst, openWaterNorth: site.openWaterNorth, horizonDeg: site.horizonDeg, mltOffsetH: site.mltOffsetH ?? null };
  return base + skyPenalty(facts, { utcHoursMid: 0, dark: 'fully-dark', moon: 'negligible' }, lightPollutionTerm(site.bortleEst)) + M0.mltPenalty.core;
}

export function alertThreshold(
  sites: readonly Site[],
  origin: LatLon,
  maxDriveMin: number,
  drive: (o: LatLon, s: Site) => DriveEstimate = straightLineDrive,
): { kp: number; siteId: string } | null {
  let best: { kp: number; siteId: string } | null = null;
  for (const s of sites) {
    if (s.access.status === 'posted-hours-closed-at-night' || s.access.status === 'permit-required' || drive(origin, s).minutes > maxDriveMin) continue;
    const kp = kpReqAtMagneticMidnight(s);
    if (kp !== null && (best === null || kp < best.kp)) best = { kp, siteId: s.id };
  }
  return best && { kp: Math.min(9, Math.max(0, Math.round(best.kp * 100) / 100)), siteId: best.siteId };
}
