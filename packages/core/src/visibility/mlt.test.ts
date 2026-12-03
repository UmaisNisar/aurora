import { describe, expect, it } from 'vitest';
import fixture from './mlt-fixture.json' with { type: 'json' };
import { approxMlt, eotHours, siteMlt } from './mlt.ts';

const wrapDiff = (a: number, b: number) => Math.abs(((a - b + 36) % 24) - 12);
const samples = fixture.samples.map((s) => ({ ...s, atMs: Date.parse(s.at) }));

describe('magnetic local time (§4.1)', () => {
  it('matches aacgmv2 within 0.35 h at every reference sample (3 sites, 5 months, 4 night hours)', () => {
    expect(samples.length).toBeGreaterThanOrEqual(60);
    const errors = samples.map((s) => wrapDiff(siteMlt(s.atMs, s.lon, s.mltOffsetH), s.mlt));
    expect(Math.max(...errors)).toBeLessThan(0.35);
  });

  it('is a clear improvement on local mean solar time, which the fixture puts up to ~0.8 h off', () => {
    const err = (f: (s: (typeof samples)[number]) => number) => samples.reduce((sum, s) => sum + wrapDiff(f(s), s.mlt), 0) / samples.length;
    const withOffset = err((s) => siteMlt(s.atMs, s.lon, s.mltOffsetH));
    const meanSolar = err((s) => approxMlt(((s.atMs % 86_400_000) / 3_600_000), s.lon));
    expect(withOffset).toBeLessThan(meanSolar / 2);
  });

  it('falls back to local mean solar time without an offset', () => {
    const at = Date.parse('2026-12-01T05:00:00Z');
    expect(siteMlt(at, -81, null)).toBeCloseTo(approxMlt(5, -81), 9);
    expect(siteMlt(at, -81, undefined)).toBeCloseTo(23.6, 9);
  });

  it('equation of time: about −14 min in mid-February and +16 min in early November', () => {
    expect(eotHours(Date.parse('2026-02-11T12:00:00Z')) * 60).toBeCloseTo(-14.2, 0);
    expect(eotHours(Date.parse('2026-11-03T12:00:00Z')) * 60).toBeCloseTo(16.4, 0);
  });
});
