// §4 Component A: the activity (Kp) needed for naked-eye aurora at a site in a slot.
import type { DarkClass, MoonClass } from '../types/index.ts';
import { M0 } from '../method/m0.ts';
import { approxMlt, siteMlt } from './mlt.ts';

export { approxMlt } from './mlt.ts';

export interface SiteFacts {
  mlat: number;
  lon: number;
  bortleEst: number | null;
  openWaterNorth: boolean;
  /** Northern-horizon elevation (§4.1: 5° default, 3° for an open water horizon). */
  horizonDeg: number;
  /** AACGM MLT minus local apparent solar time (pipeline); absent = approximate MLT by local mean solar time. */
  mltOffsetH?: number | null;
}

export interface SlotContext {
  /** UTC hours (fractional) at the slot midpoint. */
  utcHoursMid: number;
  /** Epoch ms at the slot midpoint; with the site's mltOffsetH it gives AACGM-based MLT (§4.1). */
  utcMsMid?: number;
  dark: DarkClass;
  moon: MoonClass;
}

export interface KpBase {
  /** null = equatorward of table(9) + δ: not reachable by this model. */
  kp: number | null;
  outsideModelRange: boolean;
}

export interface KpRequiredModel {
  id: string;
  base(mlat: number, delta: number): KpBase;
  /** skyPenalty + mltPenalty for the slot. `lightPollutionTerm` overrides the site's term (range corners). */
  slotPenalty(site: SiteFacts, slot: SlotContext, lightPollutionTerm?: number): number;
}

/** §4.3 light-pollution term; null Bortle = not yet assessed (Phase 1 point value 0.33). */
export function lightPollutionTerm(bortleEst: number | null): number {
  const lp = M0.lightPollution;
  if (bortleEst === null) return lp.unassessed;
  if (bortleEst <= 3) return lp.le3;
  return bortleEst < 5 ? lp.b4 : lp.ge5;
}

/** The slot's magnetic local time: the per-site AACGM offset when the pipeline stored one, else local mean solar time. */
export function slotMlt(site: SiteFacts, slot: SlotContext): number {
  return slot.utcMsMid === undefined ? approxMlt(slot.utcHoursMid, site.lon) : siteMlt(slot.utcMsMid, site.lon, site.mltOffsetH);
}

export function mltPenalty(mlt: number): number {
  if (mlt >= 21 || mlt < 3) return M0.mltPenalty.core;
  if ((mlt >= 19 && mlt < 21) || (mlt >= 3 && mlt < 5)) return M0.mltPenalty.shoulder;
  return M0.mltPenalty.other;
}

/** The open-water bonus needs both facts to agree: water to the north AND the low (≤ 3°) horizon it implies. */
export const hasOpenWaterHorizon = (site: SiteFacts) => site.openWaterNorth && site.horizonDeg <= M0.openWaterMaxHorizonDeg;

export function skyPenalty(site: SiteFacts, slot: SlotContext, lpTerm: number): number {
  const sum =
    M0.moonPenalty[slot.moon] +
    lpTerm +
    (slot.dark === 'twilight-dark' ? M0.twilightPenalty : 0) +
    (hasOpenWaterHorizon(site) ? M0.openWaterNorth : 0);
  return Math.min(M0.skyPenaltyCap, sum); // the terms overlap (one bright sky), so the sum is capped
}

export const kpReqV0: KpRequiredModel = {
  id: M0.kpReqModelId,
  base(mlat, delta) {
    const t = M0.kpTable;
    const target = mlat - delta; // mlat_vis(Kp) = table(Kp) + δ, inverted
    const first = t[0]!;
    const last = t[t.length - 1]!;
    if (target >= first[1]) return { kp: first[0], outsideModelRange: true };
    if (target < last[1]) return { kp: null, outsideModelRange: false };
    for (let i = 0; i < t.length - 1; i++) {
      const [k0, m0] = t[i]!;
      const [k1, m1] = t[i + 1]!;
      if (target <= m0 && target >= m1) return { kp: k0 + ((m0 - target) / (m0 - m1)) * (k1 - k0), outsideModelRange: false };
    }
    return { kp: null, outsideModelRange: false };
  },
  slotPenalty(site, slot, lpTerm) {
    const lp = lpTerm ?? lightPollutionTerm(site.bortleEst);
    return skyPenalty(site, slot, lp) + mltPenalty(slotMlt(site, slot));
  },
};
