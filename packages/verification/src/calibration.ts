// Scores for one sample (a component × lead bin) and the pre-registered "Calibrated" switch of §12.3.
// The switch is computed and reported only; nothing applies it to the app.
import { bootstrapByNight, type BootstrapOptions, type Interval } from './bootstrap.ts';
import { brier, brierSkill, logLoss, reliabilityBins, reliabilityFit, rocAuc, type Outcome, type ReliabilityBin, type ReliabilityFit } from './scores.ts';

/** One scored evaluation. `night` is the independence unit of the bootstrap (see nightKey in match.ts). */
export interface ScoredPair { p: number; o: Outcome; night: string }

/** The BSS reference forecast for a (possibly resampled) sample. */
export interface Reference { name: string; of: (xs: readonly ScoredPair[]) => number[] }

/**
 * The sample's own base rate, recomputed in every resample. It is the best constant forecast for the sample, so
 * it is the hardest climatology to beat (the stricter reading of "BSS vs climatology").
 */
export const SAMPLE_CLIMATOLOGY: Reference = {
  name: 'sample climatology (the sample base rate)',
  of: (xs) => { const r = xs.reduce((s, x) => s + x.o, 0) / (xs.length || 1); return xs.map(() => r); },
};

export interface SampleScores {
  n: number;
  nights: number;
  /** Nights with at least one observed event (o = 1) in this sample. Each night counts once. */
  eventNights: number;
  baseRate: number | null;
  brier: number | null;
  reference: string;
  bss: number | null;
  logLoss: number | null;
  reliability: ReliabilityBin[];
  fit: ReliabilityFit;
  auc: number | null;
  ci: { brier: Interval; bss: Interval; slope: Interval; intercept: Interval; auc: Interval };
}

const cols = (xs: readonly ScoredPair[]) => [xs.map((x) => x.p), xs.map((x) => x.o)] as const;

export function scoreSample(sample: readonly ScoredPair[], opts: BootstrapOptions & { reference?: Reference } = {}): SampleScores {
  const ref = opts.reference ?? SAMPLE_CLIMATOLOGY;
  const bssOf = (xs: readonly ScoredPair[]) => { const [p, o] = cols(xs); return brierSkill(p, o, ref.of(xs)); };
  let memo: { xs: readonly ScoredPair[]; fit: ReliabilityFit } | null = null; // slope and intercept share a resample's fit
  const fitOf = (xs: readonly ScoredPair[]) => {
    if (memo?.xs !== xs) { const [p, o] = cols(xs); memo = { xs, fit: reliabilityFit(p, o) }; }
    return memo.fit;
  };
  const [p, o] = cols(sample);
  const ci = bootstrapByNight(sample, (x) => x.night, {
    brier: (xs) => brier(...cols(xs)),
    bss: bssOf,
    slope: (xs) => { const f = fitOf(xs); return f.ok ? f.slope : null; },
    intercept: (xs) => { const f = fitOf(xs); return f.ok ? f.intercept : null; },
    auc: (xs) => rocAuc(...cols(xs)),
  }, opts);
  return {
    n: sample.length,
    nights: new Set(sample.map((x) => x.night)).size,
    eventNights: new Set(sample.filter((x) => x.o === 1).map((x) => x.night)).size,
    baseRate: sample.length ? o.reduce<number>((s, y) => s + y, 0) / sample.length : null,
    brier: brier(p, o), reference: ref.name, bss: bssOf(sample), logLoss: logLoss(p, o),
    reliability: reliabilityBins(p, o), fit: fitOf(sample), auc: rocAuc(p, o), ci,
  };
}

/** §12.3, pre-registered. Changing these numbers is a methodology change, not a tuning step. */
export const SWITCH_CRITERIA = { minEventNights: 30, minEvaluations: 300, slopeLo: 0.7, slopeHi: 1.3 } as const;

export interface SwitchResult { pass: boolean; reasons: string[] }

const f3 = (x: number | null) => (x === null ? 'n/a' : x.toFixed(3));
const ciText = (c: Interval) => `[${f3(c.lo)}, ${f3(c.hi)}]`;

/** An interval the switch may use: every resample produced a value. A partial interval is a failure, not a pass. */
function whole(name: string, c: Interval, reasons: string[]): c is Interval & { lo: number; hi: number } {
  if (c.lo === null || c.hi === null || c.resamples === 0) { reasons.push(`${name} 95% CI is unavailable (no resample produced a value)`); return false; }
  if (c.failed > 0) { reasons.push(`${name} 95% CI is incomplete: ${c.failed} of ${c.resamples} resamples produced no value`); return false; }
  return true;
}

/**
 * All of: ≥ 30 independent event nights, ≥ 300 evaluations, BSS > 0 with its 95% CI excluding 0, slope 95% CI
 * inside [0.7, 1.3] (bounds inclusive, as written), intercept 95% CI including 0. Every failed criterion is named
 * with its value. Feed it definitive truth only: provisional truth never reaches the switch.
 */
export function calibratedSwitch(s: SampleScores): SwitchResult {
  const c = SWITCH_CRITERIA;
  const reasons: string[] = [];
  if (s.eventNights < c.minEventNights) reasons.push(`independent event nights ${s.eventNights} < ${c.minEventNights}`);
  if (s.n < c.minEvaluations) reasons.push(`evaluations ${s.n} < ${c.minEvaluations}`);
  if (s.bss === null || !(s.bss > 0)) reasons.push(`BSS ${f3(s.bss)} is not > 0`);
  if (whole('BSS', s.ci.bss, reasons) && !(s.ci.bss.lo > 0)) reasons.push(`BSS 95% CI ${ciText(s.ci.bss)} does not exclude 0`);
  if (!s.fit.ok) reasons.push(`reliability fit failed: ${s.fit.reason} (${s.fit.detail})`);
  if (whole('slope', s.ci.slope, reasons) && !(s.ci.slope.lo >= c.slopeLo && s.ci.slope.hi <= c.slopeHi)) {
    reasons.push(`slope 95% CI ${ciText(s.ci.slope)} is not inside [${c.slopeLo}, ${c.slopeHi}]`);
  }
  if (whole('intercept', s.ci.intercept, reasons) && !(s.ci.intercept.lo <= 0 && s.ci.intercept.hi >= 0)) {
    reasons.push(`intercept 95% CI ${ciText(s.ci.intercept)} does not include 0`);
  }
  return { pass: reasons.length === 0, reasons };
}

/** The switch over a sample: score it (with the night bootstrap), then apply the criteria. */
export const calibratedSwitchFor = (sample: readonly ScoredPair[], opts?: BootstrapOptions) => calibratedSwitch(scoreSample(sample, opts));
