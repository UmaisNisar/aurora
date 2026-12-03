import { describe, expect, it } from 'vitest';
import { mulberry32 } from './bootstrap.ts';
import { brier, brierSkill, logLoss, reliabilityBins, reliabilityFit, rocAuc, type Outcome } from './scores.ts';

describe('Brier and BSS', () => {
  it('matches a hand-worked example', () => {
    // (0.8−1)² + (0.3−0)² + (0.5−1)² = 0.04 + 0.09 + 0.25 = 0.38; / 3 = 0.12667
    expect(brier([0.8, 0.3, 0.5], [1, 0, 1])).toBeCloseTo(0.38 / 3, 12);
    // reference 0.5 everywhere: BS_ref = 0.25; BSS = 1 − 0.12667 / 0.25 = 0.49333
    expect(brierSkill([0.8, 0.3, 0.5], [1, 0, 1], [0.5, 0.5, 0.5])).toBeCloseTo(1 - 0.38 / 3 / 0.25, 12);
  });

  it('is 0 for a perfect forecast and BSS is 1 against any imperfect reference', () => {
    const rnd = mulberry32(7);
    for (let t = 0; t < 20; t++) {
      const o = Array.from({ length: 25 }, () => (rnd() < 0.4 ? 1 : 0) as Outcome);
      expect(brier(o, o)).toBe(0);
      if (o.some((y) => y) && o.some((y) => !y)) expect(brierSkill(o, o, o.map(() => 0.4))).toBe(1);
    }
  });

  it('is undefined (null), never NaN, for an empty sample or a perfect reference; rejects non-probabilities', () => {
    expect(brier([], [])).toBeNull();
    expect(brierSkill([0.2, 0.9], [0, 1], [0, 1])).toBeNull();
    expect(() => brier([1.2], [1])).toThrow(RangeError);
    expect(() => brier([0.5], [2 as Outcome])).toThrow(RangeError);
    expect(() => brier([0.5, 0.5], [1])).toThrow(RangeError);
  });
});

describe('log loss', () => {
  it('matches a hand-worked example and clips', () => {
    // −(ln 0.8 + ln 0.7) / 2 = (0.223144 + 0.356675) / 2 = 0.289909
    expect(logLoss([0.8, 0.3], [1, 0])).toBeCloseTo(0.289909, 6);
    // p = 0 for an event, clipped to 0.01: −ln 0.01 = 4.605170
    expect(logLoss([0], [1], 0.01)).toBeCloseTo(4.60517, 5);
    expect(Number.isFinite(logLoss([0, 1], [1, 0])!)).toBe(true);
  });
});

describe('reliability bins', () => {
  it('uses ten fixed bins with counts, mean forecast and observed frequency', () => {
    const bins = reliabilityBins([0.05, 0.15, 0.12, 1.0, 0.3], [0, 1, 0, 1, 1]);
    expect(bins).toHaveLength(10);
    expect(bins[0]).toEqual({ lo: 0, hi: 0.1, n: 1, meanForecast: 0.05, observedFreq: 0 });
    // bin [0.1, 0.2): 0.15 and 0.12 → mean 0.135, observed 1/2
    expect(bins[1]!.n).toBe(2);
    expect(bins[1]!.meanForecast).toBeCloseTo(0.135, 12);
    expect(bins[1]!.observedFreq).toBe(0.5);
    expect(bins[3]!.n).toBe(1); // 0.3 is in [0.3, 0.4), not [0.2, 0.3)
    // A share computed as 1 − 0.9 is 0.09999999999999998 in floating point: it belongs with 0.1, not below it.
    expect(reliabilityBins([1 - 0.9], [0])[1]!.n).toBe(1);
    expect(bins[9]).toMatchObject({ n: 1, observedFreq: 1 }); // 1.0 goes in the last bin
    expect(bins[5]).toMatchObject({ n: 0, meanForecast: null, observedFreq: null });
  });
});

describe('reliability slope and intercept', () => {
  it('recovers a hand-worked fit', () => {
    // Two forecast values: the MLE reproduces each group's observed frequency.
    // p = 0.2 (logit −ln 4), 2 of 4 events → logit 0.5 = 0; p = 0.8 (logit ln 4), 4 of 5 → logit 0.8 = ln 4.
    // a − b·ln 4 = 0 and a + b·ln 4 = ln 4 → b = 0.5, a = 0.5·ln 4 = ln 2 = 0.693147.
    const p = [0.2, 0.2, 0.2, 0.2, 0.8, 0.8, 0.8, 0.8, 0.8];
    const o: Outcome[] = [1, 1, 0, 0, 1, 1, 1, 1, 0];
    const f = reliabilityFit(p, o);
    expect(f.ok).toBe(true);
    if (f.ok) { expect(f.slope).toBeCloseTo(0.5, 8); expect(f.intercept).toBeCloseTo(Math.LN2, 8); }
  });

  it('is slope 1, intercept 0 when each forecast value is matched by its observed frequency', () => {
    // 1 of 5 at 0.2 and 4 of 5 at 0.8: a − b·ln 4 = −ln 4, a + b·ln 4 = ln 4 → b = 1, a = 0.
    const f = reliabilityFit([0.2, 0.2, 0.2, 0.2, 0.2, 0.8, 0.8, 0.8, 0.8, 0.8], [1, 0, 0, 0, 0, 1, 1, 1, 1, 0]);
    expect(f).toMatchObject({ ok: true });
    if (f.ok) { expect(f.slope).toBeCloseTo(1, 8); expect(f.intercept).toBeCloseTo(0, 8); }
  });

  it('fails clearly for one class, no spread, separation and an empty sample', () => {
    expect(reliabilityFit([0.2, 0.7], [1, 1])).toMatchObject({ ok: false, reason: 'one-class' });
    expect(reliabilityFit([0.4, 0.4, 0.4], [1, 0, 1])).toMatchObject({ ok: false, reason: 'no-spread' });
    expect(reliabilityFit([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1])).toMatchObject({ ok: false, reason: 'no-convergence' });
    expect(reliabilityFit([], [])).toMatchObject({ ok: false, reason: 'empty' });
  });
});

describe('ROC AUC', () => {
  it('matches hand-worked examples, with ties counted one half', () => {
    // events 0.35, 0.8; non-events 0.1, 0.4: 0.35>0.1, 0.35<0.4, 0.8>0.1, 0.8>0.4 → 3/4
    expect(rocAuc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBe(0.75);
    // events 0.5, 0.9; non-events 0.5, 0.2: tie ½ + 1 + 1 + 1 = 3.5 / 4
    expect(rocAuc([0.5, 0.5, 0.2, 0.9], [1, 0, 0, 1])).toBe(0.875);
    expect(rocAuc([0.3, 0.3, 0.3], [1, 0, 1])).toBe(0.5);
    expect(rocAuc([0.1, 0.9], [1, 1])).toBeNull();
  });

  it('gives 1 − AUC for reversed scores (ties included)', () => {
    const rnd = mulberry32(11);
    for (let t = 0; t < 20; t++) {
      const p = Array.from({ length: 30 }, () => Math.round(rnd() * 10) / 10); // coarse values: many ties
      const o = p.map((x) => (rnd() < x ? 1 : 0) as Outcome);
      const a = rocAuc(p, o);
      if (a === null) continue;
      expect(rocAuc(p.map((x) => 1 - x), o)).toBeCloseTo(1 - a, 12);
    }
  });
});
