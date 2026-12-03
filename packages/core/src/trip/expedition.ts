// FORECASTING_METHODOLOGY §10.4: expedition re-evaluation (deterioration notice) and reroute suggestions.
import { REC_STATE_ORDER, type ConfidenceLevel, type RecState, type SiteEvaluation } from '../types/index.ts';

export type Deterioration =
  | { kind: 'state-drop'; from: RecState; to: RecState }
  | { kind: 'window-short'; minutes: number; minWindowMin: number }
  | { kind: 'cant-tell' };

type StateAndWindow = Pick<SiteEvaluation, 'state' | 'window'>;
const rank = (s: RecState) => REC_STATE_ORDER.indexOf(s);

/**
 * A material deterioration since the trip's baseline: the state dropped at least one level, or the window fell
 * below the user's minimum (it was at or above it before). Falling to Can't tell is reported on its own: it means
 * inputs are missing or stale, not that the forecast got worse.
 */
export function deterioration(baseline: StateAndWindow, now: StateAndWindow, minWindowMin: number): Deterioration | null {
  if (baseline.state === 'cant-tell') return null;
  if (now.state === 'cant-tell') return { kind: 'cant-tell' };
  if (rank(now.state) < rank(baseline.state)) return { kind: 'state-drop', from: baseline.state, to: now.state };
  const before = baseline.window?.minutes ?? 0;
  const after = now.window?.minutes ?? 0;
  if (before >= minWindowMin && after < minWindowMin) return { kind: 'window-short', minutes: after, minWindowMin };
  return null;
}

/** One destination as seen from the current (estimated) position, departing now. */
export interface RerouteOption {
  siteId: string;
  p: number | null;
  pLow: number | null;
  pEval: number | null;
  evmMinutes: number | null;
  confidence: ConfidenceLevel;
  /** Drive from the current position (the estimate without the 1.15 margin, as in p_eval). */
  driveMin: number;
  arrivalMs: number;
  windowStartMs: number | null;
}

export interface RerouteBudget {
  /** Drive time of the trip as first planned, from the start point. */
  originalDriveMin: number;
  /** Extra driving already accepted from earlier reroutes. */
  addedSoFarMin: number;
  /** Sites already suggested on this trip (showing the same one again costs nothing). */
  suggested: readonly string[];
}

export const REROUTE = { maxSuggestions: 2, maxAddedShare: 0.5, evmMarginMin: 30 } as const;
const CONF: Record<ConfidenceLevel, number> = { low: 0, moderate: 1, high: 2 };

export function optionOf(e: SiteEvaluation): RerouteOption {
  return {
    siteId: e.siteId, p: e.p, pLow: e.pLow, pEval: e.pEval, evmMinutes: e.evmMinutes, confidence: e.confidence.level,
    driveMin: e.drive.minutes, arrivalMs: Date.parse(e.arrival), windowStartMs: e.window ? Date.parse(e.window.start) : null,
  };
}

/** Why an alternative does not qualify, or null when it does. Exposed for tests and the "why not" log. */
export function rerouteBlocker(current: RerouteOption, alt: RerouteOption, budget: RerouteBudget): string | null {
  if (current.p === null || current.pEval === null || current.evmMinutes === null) return 'current destination has no estimate';
  if (alt.p === null || alt.pLow === null || alt.pEval === null || alt.evmMinutes === null) return 'no estimate';
  if (alt.windowStartMs === null || alt.arrivalMs > alt.windowStartMs) return 'not reachable before its window starts';
  if (CONF[alt.confidence] < CONF[current.confidence]) return 'lower confidence';
  if (alt.pEval < current.pEval) return 'lower drive-adjusted chance';
  if (!(alt.pLow > current.p) && alt.evmMinutes < current.evmMinutes + REROUTE.evmMarginMin) return 'not clearly better';
  const added = alt.driveMin - current.driveMin;
  if (added > REROUTE.maxAddedShare * current.driveMin) return 'adds more than half the remaining drive';
  if (budget.addedSoFarMin + Math.max(0, added) > REROUTE.maxAddedShare * budget.originalDriveMin) return 'trip would grow by more than half';
  if (!budget.suggested.includes(alt.siteId) && budget.suggested.length >= REROUTE.maxSuggestions) return 'two suggestions already made on this trip';
  return null;
}

/** The best qualifying alternative (highest p_eval, then EVM), with the drive it adds; null when none qualifies. */
export function rerouteSuggestion(current: RerouteOption, alternatives: readonly RerouteOption[], budget: RerouteBudget): { option: RerouteOption; addedMin: number } | null {
  let best: RerouteOption | null = null;
  for (const alt of alternatives) {
    if (alt.siteId === current.siteId || rerouteBlocker(current, alt, budget) !== null) continue;
    if (!best || alt.pEval! > best.pEval! || (alt.pEval === best.pEval && alt.evmMinutes! > best.evmMinutes!)) best = alt;
  }
  return best ? { option: best, addedMin: best.driveMin - current.driveMin } : null;
}
