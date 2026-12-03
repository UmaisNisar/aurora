// §9 forecast confidence, separate from the chance.
import type { Confidence, ConfidenceFactor, ConfidenceLevel } from '../types/index.ts';
import { M0 } from '../method/m0.ts';

export interface ConfidenceInput {
  leadH: number;
  /** GFZ member Kp at the window's median slot; empty when GFZ is missing. */
  gfzKp: number[];
  swpcKp: number | null;
  /** Nowcast only: the persisted observation. It joins the spread and must agree with the GFZ median for 2. */
  persistenceKp?: number | null;
  disputedShare: number; // share of window slots that are disputed
  ensPresent: boolean;
  /** Usable deterministic cloud runs; agreement cannot be judged from fewer than 2. */
  detRuns: number;
  /** |ensemble − deterministic| clear share over the dark slots after arrival; null when either side is missing. */
  ensDetGap?: number | null;
  /** Inputs past their soft limit (stale inputs count too: they were dropped). */
  agedCount: number;
  caps: string[]; // plain-language reasons that force Low
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Activity disagreement at the window's median slot, from the values confidence scores: the GFZ members'
 * spread and |SWPC − GFZ median|. Null when there is nothing to compare (no GFZ, or no SWPC for the gap).
 */
export function activityGaps(c: Pick<ConfidenceInput, 'gfzKp' | 'swpcKp'>): { gfzSpread: number | null; swpcGap: number | null } {
  if (c.gfzKp.length === 0) return { gfzSpread: null, swpcGap: null };
  return { gfzSpread: Math.max(...c.gfzKp) - Math.min(...c.gfzKp), swpcGap: c.swpcKp === null ? null : Math.abs(c.swpcKp - median(c.gfzKp)) };
}

export function scoreConfidence(c: ConfidenceInput): Confidence {
  const k = M0.confidence;
  const lead: ConfidenceFactor =
    c.leadH <= k.leadHighH ? { name: 'lead', score: 2, text: 'The window starts within 6 hours' }
    : c.leadH <= k.leadMidH ? { name: 'lead', score: 1, text: 'The window is 6 to 24 hours away' }
    : { name: 'lead', score: 0, text: 'The window is more than a day away' };

  let act: ConfidenceFactor;
  if (c.gfzKp.length === 0) act = { name: 'activity-agreement', score: 0, text: 'No activity ensemble to check agreement against' };
  else {
    const p = c.persistenceKp ?? null;
    const all = p === null ? c.gfzKp : [...c.gfzKp, p];
    const spread = Math.max(...all) - Math.min(...all);
    const med = median(c.gfzKp);
    const { swpcGap } = activityGaps(c);
    const swpcOk = swpcGap !== null && swpcGap <= k.swpcGfzMax;
    const persistOk = p === null || Math.abs(p - med) <= k.swpcGfzMax;
    act =
      spread <= k.spreadHigh && swpcOk && persistOk ? { name: 'activity-agreement', score: 2, text: 'Activity forecasts agree' }
      : spread <= k.spreadMid ? { name: 'activity-agreement', score: 1, text: 'Activity forecasts partly agree' }
      : { name: 'activity-agreement', score: 0, text: 'Activity forecasts disagree' };
  }

  let sky: ConfidenceFactor =
    c.detRuns < 2 && c.disputedShare <= k.disputedShareMid ? { name: 'sky-agreement', score: 1, text: 'Only one cloud model is available, so agreement cannot be checked' }
    : c.disputedShare === 0 && c.ensPresent ? { name: 'sky-agreement', score: 2, text: 'Cloud models agree' }
    : c.disputedShare <= k.disputedShareMid
      ? { name: 'sky-agreement', score: 1, text: c.ensPresent ? 'Cloud models mostly agree' : 'Cloud models mostly agree, but the ensemble is missing' }
      : { name: 'sky-agreement', score: 0, text: 'Cloud models disagree' };
  // The ensemble and the deterministic runs disagree on how clear the night is: one level lower.
  if (c.ensDetGap != null && c.ensDetGap > M0.ensDetDisagreement && sky.score > 0) {
    sky = { name: 'sky-agreement', score: sky.score === 2 ? 1 : 0, text: 'The cloud ensemble and the main cloud models disagree' };
  }

  const fresh: ConfidenceFactor =
    c.agedCount === 0 ? { name: 'freshness', score: 2, text: 'All inputs are fresh' }
    : c.agedCount === 1 ? { name: 'freshness', score: 1, text: 'One input is aging' }
    : { name: 'freshness', score: 0, text: 'Several inputs are aging or out of date' };

  const factors = [lead, act, sky, fresh];
  const total = factors.reduce((s, f) => s + f.score, 0);
  let level: ConfidenceLevel = total >= k.highTotal && factors.every((f) => f.score > 0) ? 'high' : total >= k.moderateTotal ? 'moderate' : 'low';
  if (c.caps.length > 0) level = 'low';
  const weakest = factors.reduce((w, f) => (f.score < w.score ? f : w), factors[0]!);
  return { level, factors, weakest: weakest.score === 2 ? 'No factor is weak' : weakest.text, caps: [...c.caps] };
}

export const CONFIDENCE_ORDER: readonly ConfidenceLevel[] = ['low', 'moderate', 'high'];
export const atLeast = (c: ConfidenceLevel, min: ConfidenceLevel) => CONFIDENCE_ORDER.indexOf(c) >= CONFIDENCE_ORDER.indexOf(min);
