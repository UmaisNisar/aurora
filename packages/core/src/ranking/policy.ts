// §10.2 recommendation states (policy-v0): rows, long-drive rule, caps, disabled states, reachability.
import type { ConfidenceLevel, RecState } from '../types/index.ts';
import { REC_STATE_ORDER } from '../types/index.ts';
import { M0, byLead } from '../method/m0.ts';
import { atLeast, scoreConfidence } from '../uncertainty/confidence.ts';
import { combine, sensitivityRange, type Pairing } from '../probability/pairing.ts';
import { formatDuration } from '../geo/index.ts';

export const rank = (s: RecState) => REC_STATE_ORDER.indexOf(s);

export const STATE_LABEL: Record<RecState, string> = {
  'cant-tell': "Can't tell yet",
  'not-worth': 'Not worth the trip',
  developing: 'Conditions developing',
  possible: 'Possible opportunity',
  promising: 'Promising opportunity',
  strong: 'Strong opportunity',
  exceptional: 'Exceptional opportunity',
};

/** p_eval = p − min(T / 6, 1) · (p − p_low): one smooth drive-time mechanism, no cliff. */
export const pEvalOf = (p: number, pLow: number, driveH: number) => p - Math.min(driveH / M0.driveSlideHours, 1) * (p - pLow);

export interface PolicyInput {
  pEval: number;
  evm: number;
  windowMin: number;
  confidence: ConfidenceLevel;
  driveH: number;
  leadH: number;
  /** ≥ 20% of the forecast activity weight reaches kpReq in a dark slot, or a ≥ G1 watch covers the night. */
  developing: boolean;
  gfzMissing: boolean;
  /** §15.13 inputs: the top of the plausible range and its EVM. */
  pHigh?: number;
  evmHigh?: number;
  /** Activity or sky climatology is missing (the Low cap applies). */
  noClimatology?: boolean;
  notReachableByModel: boolean;
}

export interface PolicyResult {
  state: RecState;
  /** The highest row whose rule holds, before any cap or disabled state. */
  policyState: RecState;
  reasons: string[];
  caps: string[];
}

export function decideState(x: PolicyInput, enabled: readonly RecState[] = M0.enabledStates): PolicyResult {
  const t = M0.states;
  const reasons: string[] = [];
  const caps: string[] = [];
  let state = 'not-worth' as RecState;
  if (x.pEval >= t.exceptional.pEval && x.windowMin >= t.exceptional.window && x.evm >= t.exceptional.evm && x.confidence === 'high' && x.leadH <= t.exceptional.maxLeadH) state = 'exceptional';
  else if (x.pEval >= t.strong.pEval && x.windowMin >= t.strong.window && x.evm >= t.strong.evm && atLeast(x.confidence, 'moderate')) state = 'strong';
  else if (x.pEval >= t.promising.pEval && x.windowMin >= t.promising.window && x.evm >= t.promising.evm) state = 'promising';
  else if (x.pEval >= t.possible.pEval && x.evm >= t.possible.evm) state = 'possible';
  else if (x.developing) state = 'developing';
  const upside = state === 'not-worth' && (x.pHigh ?? 0) >= M0.upside.pHigh && (x.evmHigh ?? 0) >= M0.upside.evmHigh;
  if (upside) state = 'developing';
  const policyState = state;

  // Reasons never carry a bare percentage: the only chance shown is the headline one, with its range
  // and the Experimental label (PRODUCT_SPEC §3, §8). p_eval stays an internal threshold value.
  if (state === 'not-worth') reasons.push('The chance and the expected viewing time are too low to be worth the trip');
  else if (upside) reasons.push('Could be much better than the central estimate — the estimate depends on unverified assumptions');
  else if (state === 'developing') reasons.push('Something is building, but it is too early or too uncertain to act on');
  else reasons.push(`About ${formatDuration(Math.round(x.evm))} of expected viewing in a ${formatDuration(x.windowMin)} window (experimental estimate${x.driveH > 2 ? ', adjusted down for the long drive' : ''})`);

  // Long drives (owner decision 2026-11-29): experimental chances never justify them on their own.
  if (rank(state) >= rank('promising')) {
    const ld = M0.longDrive;
    if (x.driveH > ld.needShortLeadAboveH && x.leadH > ld.maxLeadH) {
      state = 'possible';
      caps.push('Long drive: the evidence this far ahead is not strong enough');
    } else if (x.driveH > ld.needModerateAboveH && !atLeast(x.confidence, 'moderate')) {
      state = 'possible';
      caps.push('Long drive: forecast confidence is too low to recommend it more strongly');
    }
  }
  if (x.noClimatology && x.leadH > M0.noClimatologyMaxLeadH && rank(state) > rank('possible')) {
    state = 'possible';
    caps.push('Too far ahead to rate higher without a historical baseline');
  }
  if (x.gfzMissing && rank(state) > rank('developing')) {
    state = 'developing';
    caps.push('The GFZ activity ensemble is missing; the SWPC forecast alone has little skill beyond a day');
  }
  if (x.notReachableByModel && rank(state) > rank('not-worth')) {
    state = 'not-worth';
    caps.push('This site is too far south for the current visibility model');
  }
  if (!enabled.includes(state)) {
    let s: RecState = state;
    while (!enabled.includes(s)) s = REC_STATE_ORDER[rank(s) - 1]!;
    state = s;
    caps.push('Higher ratings are switched off until the visibility model is upgraded');
  }
  return { state, policyState, reasons, caps };
}

// ─── Reachability (§10.2) ────────────────────────────────────────────────────────────────────

export interface ReachabilityCell {
  driveH: number;
  leadH: number;
  /** false when the lead is shorter than the time needed to drive there and dark-adapt. */
  arrivable: boolean;
  p: number | null;
  pLow: number | null;
  pEval: number | null;
  confidence: ConfidenceLevel | null;
  /** Best state under policy-v0 rows, long-drive rule and caps, before disabled states. */
  best: RecState | null;
  /** What the app would show (Strong and Exceptional are disabled in m0). */
  shown: RecState | null;
}

export const REACH_DRIVES_H = [0.5, 1, 2, 3, 4, 5, 6, 8] as const;
export const REACH_LEADS_H = [1, 3, 6, 12, 24, 48, 72] as const;

/**
 * The best state each (drive, lead) can reach when every input is present, fresh and in perfect
 * agreement: every forecast activity member clears kpReq and every forecast sky run is clear for a
 * 6-h dark window. With climatology, its members are present and, being climatology, give no
 * sighting. Without it (the Phase 1 shipping config), the p/2 range variant and the Low cap apply.
 * It runs the real λ, range, confidence and policy functions; only the pairing is closed-form.
 */
export function reachabilityTable(opts: { withClimatology?: boolean; windowMin?: number } = {}): ReachabilityCell[] {
  const clim = opts.withClimatology ?? true;
  const windowMin = opts.windowMin ?? 360;
  const n = windowMin / M0.slotMinutes;
  const ones = new Float64Array(n).fill(1);
  const zeros = new Float64Array(n);
  const perfect: Pairing = { H: [[1, 0], [0, 0]], pa: [ones, zeros], ps: [ones, zeros] };
  const cells: ReachabilityCell[] = [];
  for (const driveH of REACH_DRIVES_H) {
    for (const leadH of REACH_LEADS_H) {
      const arrivable = leadH * 60 >= M0.driveFactor * driveH * 60 + M0.arrivalBufferMin + M0.darkAdaptMin;
      if (!arrivable) {
        cells.push({ driveH, leadH, arrivable, p: null, pLow: null, pEval: null, confidence: null, best: null, shown: null });
        continue;
      }
      const la = clim ? byLead(M0.lambdaAct, leadH)! : 0;
      const ls = clim ? byLead(M0.lambdaSky, leadH)! : 0;
      const point = combine(perfect, [1 - la, la], [1 - ls, ls], M0.presenceFraction, M0.slotMinutes);
      const range = sensitivityRange({ p: point.p, corners: [perfect], lambdaAct: la, lambdaSky: ls, hasClimAct: clim, hasClimSky: clim, nEff: 11, slotMin: M0.slotMinutes });
      const pEval = pEvalOf(point.p, range.pLow, driveH);
      const conf = scoreConfidence({ leadH, gfzKp: [9, 9, 9, 9, 9, 9, 9, 9, 9, 9], swpcKp: 9, disputedShare: 0, ensPresent: true, detRuns: 2, agedCount: 0, caps: clim ? [] : ['No climatological baseline yet'] });
      const input: PolicyInput = { pEval, evm: point.evm, windowMin, confidence: conf.level, driveH, leadH, developing: true, gfzMissing: false, noClimatology: !clim, notReachableByModel: false };
      const all = decideState(input, REC_STATE_ORDER);
      const shown = decideState(input);
      cells.push({ driveH, leadH, arrivable, p: point.p, pLow: range.pLow, pEval, confidence: conf.level, best: all.state, shown: shown.state });
    }
  }
  return cells;
}

/** Plain-text rendering of the reachability table (rows = drive hours, columns = lead hours). */
export function formatReachability(cells: ReachabilityCell[]): string {
  const head = ['drive\\lead', ...REACH_LEADS_H.map((l) => `${l}h`)];
  const rows = REACH_DRIVES_H.map((d) => [
    `${d}h`,
    ...REACH_LEADS_H.map((l) => {
      const c = cells.find((x) => x.driveH === d && x.leadH === l);
      return !c || !c.arrivable ? '—' : `${c.best}${c.best !== c.shown ? `→${c.shown}` : ''} ${Math.round(c.pEval! * 100)}%`;
    }),
  ]);
  const w = head.map((_, i) => Math.max(...[head, ...rows].map((r) => r[i]!.length)));
  return [head, ...rows].map((r) => r.map((s, i) => s.padEnd(w[i]!)).join(' | ')).join('\n');
}
