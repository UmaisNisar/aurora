import { describe, expect, it } from 'vitest';
import { chanceDisplay } from './chance.ts';

describe('chance display rules', () => {
  it('shows a point and a range, rounded the engine way (low down, high up, to 5%)', () => {
    const c = chanceDisplay(0.47, 0.28, 0.56);
    expect(c.kind).toBe('range');
    expect(c.text).toBe('~45% (25–60%)');
    expect(c.detail).toBe('25–60%');
    expect(c.spoken).toBe('about 45 percent, range 25 to 60 percent, experimental');
  });
  it('keeps the range for a range at least 60 points wide, and adds "very uncertain"', () => {
    const c = chanceDisplay(0.736, 0, 1);
    expect(c.kind).toBe('wide');
    expect(c.text).toBe('~75% · range <5–100%, very uncertain');
    expect(c.detail).toBe('<5–100% · very uncertain');
    expect(c.spoken).toBe('about 75 percent, range under 5 to 100 percent, very uncertain, experimental');
  });
  it('always shows a range wherever there is a point', () => {
    for (const [p, lo, hi] of [[0.736, 0, 1], [0.3, 0.1, 0.7], [0.47, 0.28, 0.56], [0.01, 0, 0.1], [0, 0, 0]] as const) {
      const c = chanceDisplay(p, lo, hi);
      expect(c.range).toMatch(/%$/);
      expect(c.text).toContain(c.range ?? 'x');
    }
  });
  it('uses the threshold on the raw range, inclusive', () => {
    expect(chanceDisplay(0.3, 0.1, 0.7).kind).toBe('wide'); // exactly 0.6
    expect(chanceDisplay(0.3, 0.1, 0.69).kind).toBe('range');
  });
  it('never invents a number when a part is missing', () => {
    for (const c of [chanceDisplay(null, 0.2, 0.4), chanceDisplay(0.3, null, 0.4), chanceDisplay(0.3, 0.2, null)]) {
      expect(c.kind).toBe('missing');
      expect(c.text).not.toMatch(/\d/);
    }
  });
});

describe('values that round to zero', () => {
  it('read "<5", never "~0%", for the point and either end of the range', () => {
    const narrow = chanceDisplay(0.01, 0, 0.13);
    expect(narrow.text).toBe('<5% (<5–15%)');
    expect(narrow.spoken).toMatch(/^under 5 percent, range under 5 to 15 percent/);
    const wide = chanceDisplay(0.0, 0, 0.99);
    expect(wide.text).toBe('<5% · range <5–100%, very uncertain');
    expect(chanceDisplay(0, 0, 0).text).toBe('<5% (<5%)');
    expect(chanceDisplay(0.3, 0.2, 0.4).point).toBe('~30%');
  });
});
