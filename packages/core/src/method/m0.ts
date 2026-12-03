// Method m1 (the constant keeps its original name M0): every tunable of the forecast engine, in one place
// (FORECASTING_METHODOLOGY.md rev 3).
// Values marked "prior" are guesses waiting for calibration. Changing any value bumps the method version.
import type { RecState } from '../types/index.ts';

const ENABLED_STATES: readonly RecState[] = ['cant-tell', 'not-worth', 'developing', 'possible', 'promising'];

export const M0 = {
  methodVersion: 'm1',
  policyVersion: 'policy-v0',
  kpReqModelId: 'kpReq-v0',
  methodStatus: 'experimental' as const,
  slotMinutes: 30,

  // §4.2 kpReq-v0: NOAA G-scale "seen as low as" (Kp 6–9) plus a prior 2°/Kp extension below Kp 6.
  // [Kp, geomagnetic latitude in degrees]
  kpTable: [[3, 61], [4, 59], [5, 57], [6, 55], [7, 50], [8, 45], [9, 40]] as ReadonlyArray<readonly [number, number]>,
  delta: 1.5, // §4.2 typicality offset δ (prior, median)
  deltaCorners: [0, 3], // §8.3 δ band corners

  // §4.3 slot adjustments (all priors)
  moonPenalty: { negligible: 0, some: 0.33, bright: 0.67 },
  lightPollution: { le3: 0, b4: 0.33, ge5: 0.67, unassessed: 0.33, unassessedCorners: [0, 0.67] },
  twilightPenalty: 0.33,
  openWaterNorth: -0.33,
  openWaterMaxHorizonDeg: 3, // §4.1 open lake horizon is 3°; the bonus applies only when horizonDeg agrees
  skyPenaltyCap: 1.0,
  mltPenalty: { core: 0, shoulder: 0.33, other: 0.67 }, // core 21–03, shoulder 19–21 / 03–05 (MLT hours)

  // §5.1 regimes and forecast weights
  nowcastMaxMin: 45,
  beyondH: 72,
  nowcast: { persistence: 0.5, gfzTotal: 0.5 },
  short: { gfzTotal: 0.8, swpc: 0.2 },
  // §5.3 λ_act(L) by lead to the window start (priors)
  lambdaAct: [[3, 0.1], [24, 0.25], [72, 0.45]] as ReadonlyArray<readonly [number, number]>,

  // §6 sky
  highCloudFactor: 0.5, // ceff = max(low, mid, 0.5·high) (prior)
  clearCeffMax: 30, // clear slot: ceff ≤ 30% (prior)
  clearCorners: [20, 40], // §8.3
  minVisibilityM: 1000,
  skyWeights: { withEnsDetTotal: 0.5, withEnsEnsTotal: 0.5, noEnsDetTotal: 1.0 }, // 0.25 each of two runs, 0.5 each without ENS
  lambdaSky: [[12, 0.05], [48, 0.15], [72, 0.3]] as ReadonlyArray<readonly [number, number]>,
  disputedPoints: 40, // deterministic runs differ by > 40 points in ceff
  // §9 ensemble vs deterministic: their clear shares over the dark slots after arrival differ by > 0.4 (prior).
  // Lowers sky agreement by one level and adds a "What could go wrong" item; p is unchanged.
  ensDetDisagreement: 0.4,

  // §7 darkness and moon
  notDarkAboveDeg: -12,
  fullyDarkAtOrBelowDeg: -18,
  moonNegligibleIllum: 0.25,
  moonBrightIllum: 0.6,
  moonBrightAltDeg: 10,

  // §8.2 pairing, §8.3 range
  presenceFraction: 0.5, // prior: how bursty aurora is within a slot
  presenceCorners: [0.3, 0.7],
  lambdaCornerFactors: [0.5, 1.5],
  noClimActLambda: 0.5, // §8.3 Phase 1: corners move λ_act = 0.5 toward 0 (p/2)
  marginZ: 1.96,

  // §9 confidence
  confidence: { leadHighH: 6, leadMidH: 24, spreadHigh: 1, spreadMid: 2, swpcGfzMax: 1, disputedShareMid: 0.25, highTotal: 7, moderateTotal: 4 },

  // §10.1 window and timing
  driveFactor: 1.15,
  arrivalBufferMin: 10,
  darkAdaptMin: 15,
  leaveByBufferMin: 25,
  windowRunFraction: 0.5, // runs of slots with v_s ≥ 0.5 · max v_s
  straightLine: { detour: 1.25, kmh: 75 }, // Phase 1 drive time (priors)
  cellDeg: 0.05, // §7 (architecture) origin cell

  // §10.2 policy-v0
  driveSlideHours: 6, // p_eval = p − min(T/6, 1)·(p − p_low)
  developingActivityShare: 0.2,
  states: {
    possible: { pEval: 0.1, evm: 10 },
    promising: { pEval: 0.2, window: 30, evm: 20 },
    strong: { pEval: 0.35, window: 45, evm: 35 },
    // maxLeadH: §10.2 states Exceptional is impossible beyond a 6-h lead; §9 alone would allow High at 12 h, so it is explicit.
    exceptional: { pEval: 0.55, window: 60, evm: 60, maxLeadH: 6 },
  },
  longDrive: { needModerateAboveH: 2, needShortLeadAboveH: 4, maxLeadH: 12 },
  // §15.11 without a climatological baseline (either component), a recommended window more than 24 h
  // ahead is capped at Possible: lead time otherwise has no effect on the state.
  noClimatologyMaxLeadH: 24,
  // §15.13 upside uncertainty: Not worth the trip becomes Conditions developing when the plausible range
  // reaches pHigh ≥ 0.25 with the high EVM ≥ 10 min (the answer rests on unverified priors).
  upside: { pHigh: 0.25, evmHigh: 10 },
  enabledStates: ENABLED_STATES,

  // §11.2 freshness limits, minutes [soft, hard]
  freshness: {
    nowcast: [10, 30],
    gfz: [240, 720],
    swpc: [360, 1440],
    cloud: [540, 1080],
    bundle: [30, 180],
  } as Record<'nowcast' | 'gfz' | 'swpc' | 'cloud' | 'bundle', readonly [number, number]>,
} as const;

export type M0Config = typeof M0;

/** Step function over [maxLeadHours, value] rows; null beyond the last row. */
export function byLead(rows: ReadonlyArray<readonly [number, number]>, leadH: number): number | null {
  for (const [maxH, v] of rows) if (leadH <= maxH) return v;
  return null;
}
