import { describe, expect, it } from 'vitest';
import { bootstrapByNight, mulberry32, type Interval } from './bootstrap.ts';
import { calibratedSwitch, calibratedSwitchFor, scoreSample, type SampleScores, type ScoredPair } from './calibration.ts';
import { brier } from './scores.ts';

/** `nights` nights of `perNight` evaluations, p uniform in [0.02, 0.98], outcome ~ Bernoulli(truth(p)). */
function synthetic(nights: number, perNight: number, seed: number, truth = (p: number) => p): ScoredPair[] {
  const rnd = mulberry32(seed);
  const out: ScoredPair[] = [];
  for (let n = 0; n < nights; n++) for (let k = 0; k < perNight; k++) {
    const p = 0.02 + 0.96 * rnd();
    out.push({ p, o: rnd() < truth(p) ? 1 : 0, night: `n${String(n).padStart(3, '0')}` });
  }
  return out;
}

describe('block bootstrap by night', () => {
  it('is deterministic for a seed', () => {
    const xs = synthetic(20, 5, 1);
    const stat = { brier: (s: readonly ScoredPair[]) => brier(s.map((x) => x.p), s.map((x) => x.o)) };
    const a = bootstrapByNight(xs, (x) => x.night, stat, { seed: 42, resamples: 200 });
    expect(bootstrapByNight(xs, (x) => x.night, stat, { seed: 42, resamples: 200 })).toEqual(a);
    expect(bootstrapByNight(xs, (x) => x.night, stat, { seed: 43, resamples: 200 })).not.toEqual(a);
  });

  it('resamples whole nights, not single evaluations', () => {
    // Nights of 1 and 9 evaluations. Counting evaluations per resample gives 1+1 = 2, 1+9 = 10 or 9+9 = 18;
    // an evaluation-level bootstrap would always give 10.
    const xs = [{ night: 'a' }, ...Array.from({ length: 9 }, () => ({ night: 'b' }))];
    const ci = bootstrapByNight(xs, (x) => x.night, { count: (s) => s.length }, { resamples: 500 });
    expect(ci.count).toEqual({ lo: 2, hi: 18, failed: 0, resamples: 500 });
  });

  it('collapses to the point estimate when there is one night', () => {
    const xs: ScoredPair[] = [{ p: 0.2, o: 0, night: 'x' }, { p: 0.7, o: 1, night: 'x' }];
    // Brier = (0.04 + 0.09) / 2 = 0.065 in every resample
    const ci = bootstrapByNight(xs, (x) => x.night, { b: (s) => brier(s.map((x) => x.p), s.map((x) => x.o)) }, { resamples: 50 });
    expect(ci.b.lo).toBeCloseTo(0.065, 12);
    expect(ci.b.hi).toBeCloseTo(0.065, 12);
  });

  it('counts resamples whose statistic is undefined', () => {
    const ci = bootstrapByNight([{ night: 'a' }], (x) => x.night, { none: () => null }, { resamples: 30 });
    expect(ci.none).toEqual({ lo: null, hi: null, failed: 30, resamples: 30 });
    expect(bootstrapByNight([] as { night: string }[], (x) => x.night, { n: (s) => s.length }).n).toEqual({ lo: null, hi: null, failed: 0, resamples: 0 });
  });

  it('gives intervals that contain the point estimate for well-behaved samples', () => {
    for (const seed of [1, 2, 3]) {
      const s = scoreSample(synthetic(60, 10, seed), { resamples: 300 });
      const inside = (x: number | null, c: Interval) => x !== null && c.lo! <= x && x <= c.hi!;
      expect(inside(s.brier, s.ci.brier)).toBe(true);
      expect(inside(s.bss, s.ci.bss)).toBe(true);
      expect(inside(s.auc, s.ci.auc)).toBe(true);
      expect(s.fit.ok && inside(s.fit.slope, s.ci.slope) && inside(s.fit.intercept, s.ci.intercept)).toBe(true);
    }
  });
});

describe('the pre-registered Calibrated switch (§12.3)', () => {
  it('passes a large calibrated sample', () => {
    // A correct 95% intercept CI misses 0 for ~5% of calibrated samples (2 of seeds 1–40 here, e.g. seed 5;
    // mean slope 0.994, mean intercept 0.008 over the 40), so the seed is fixed to one inside the 95%.
    expect(calibratedSwitchFor(synthetic(100, 20, 6))).toEqual({ pass: true, reasons: [] });
  });

  it('fails an overconfident forecast on the slope', () => {
    // True chance moves only 0.4 as far from 0.5 as the forecast: slope well below 0.7.
    const r = calibratedSwitchFor(synthetic(100, 20, 5, (p) => 0.5 + 0.4 * (p - 0.5)));
    expect(r.pass).toBe(false);
    expect(r.reasons.some((x) => /^slope 95% CI .* is not inside \[0\.7, 1\.3\]$/.test(x))).toBe(true);
  });

  it('counts each night with at least one event once', () => {
    // night a: no event; b: one event; c: two events → 3 nights, 2 event nights
    const s = scoreSample([
      { p: 0.1, o: 0, night: 'a' }, { p: 0.2, o: 0, night: 'a' }, { p: 0.6, o: 1, night: 'b' },
      { p: 0.3, o: 0, night: 'b' }, { p: 0.8, o: 1, night: 'c' }, { p: 0.7, o: 1, night: 'c' },
    ], { resamples: 20 });
    expect([s.n, s.nights, s.eventNights, s.baseRate]).toEqual([6, 3, 2, 0.5]);
  });

  it('names the sample-size criteria with their values', () => {
    const r = calibratedSwitchFor(synthetic(10, 5, 3), { resamples: 200 });
    expect(r.pass).toBe(false);
    expect(r.reasons).toContain('evaluations 50 < 300');
    expect(r.reasons.some((x) => /^independent event nights \d+ < 30$/.test(x))).toBe(true);
  });

  // Hand-built scores isolate each criterion.
  const iv = (lo: number, hi: number, failed = 0): Interval => ({ lo, hi, failed, resamples: 1000 });
  const good: SampleScores = {
    n: 300, nights: 40, eventNights: 30, baseRate: 0.3, brier: 0.15, reference: 'test', bss: 0.1, logLoss: 0.5, reliability: [],
    fit: { ok: true, slope: 1, intercept: 0, iterations: 5 }, auc: 0.7,
    ci: { brier: iv(0.1, 0.2), bss: iv(0.01, 0.2), slope: iv(0.7, 1.3), intercept: iv(-0.1, 0.1), auc: iv(0.6, 0.8) },
  };
  it('passes exactly at the thresholds (bounds inclusive)', () => {
    expect(calibratedSwitch(good)).toEqual({ pass: true, reasons: [] });
    expect(calibratedSwitch({ ...good, ci: { ...good.ci, intercept: iv(0, 0.2) } }).pass).toBe(true);
  });

  it('fails each criterion alone, naming it', () => {
    const one = (s: Partial<SampleScores>, ci: Partial<SampleScores['ci']> = {}) => calibratedSwitch({ ...good, ...s, ci: { ...good.ci, ...ci } }).reasons;
    expect(one({ eventNights: 29 })).toEqual(['independent event nights 29 < 30']);
    expect(one({ n: 299 })).toEqual(['evaluations 299 < 300']);
    expect(one({ bss: 0 })).toEqual(['BSS 0.000 is not > 0']);
    expect(one({}, { bss: iv(-0.01, 0.2) })).toEqual(['BSS 95% CI [-0.010, 0.200] does not exclude 0']);
    expect(one({}, { slope: iv(0.69, 1.2) })).toEqual(['slope 95% CI [0.690, 1.200] is not inside [0.7, 1.3]']);
    expect(one({}, { slope: iv(0.8, 1.31) })).toEqual(['slope 95% CI [0.800, 1.310] is not inside [0.7, 1.3]']);
    expect(one({}, { intercept: iv(0.01, 0.3) })).toEqual(['intercept 95% CI [0.010, 0.300] does not include 0']);
    expect(one({}, { slope: iv(0.8, 1.2, 3) })).toEqual(['slope 95% CI is incomplete: 3 of 1000 resamples produced no value']);
    expect(one({ fit: { ok: false, reason: 'one-class', detail: 'every outcome is 0' } })).toEqual(['reliability fit failed: one-class (every outcome is 0)']);
  });
});
