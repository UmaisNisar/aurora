import { describe, expect, it } from 'vitest';
import { REC_STATE_ORDER, type RecState, type SiteEvaluation } from '../types/index.ts';
import { rng, site } from '../engine/testBundle.ts';
import { straightLineDrive } from '../geo/index.ts';
import { deterioration, rerouteBlocker, rerouteSuggestion, type RerouteBudget, type RerouteOption } from './expedition.ts';
import { clothingBand, feelsLike, windChill } from './weather.ts';
import { bearingDeg, compassWord, elevationAt, GEOMAGNETIC_NORTH_POLE, reachDeg, visibleLatitude, whereToLook } from './look.ts';
import { alertThreshold, kpReqAtMagneticMidnight } from './threshold.ts';

const win = (minutes: number | null): SiteEvaluation['window'] => (minutes === null ? null : { start: '2026-12-16T03:00:00Z', end: '2026-12-16T05:00:00Z', minutes });
const sw = (state: RecState, minutes: number | null = 120) => ({ state, window: win(minutes) });

describe('deterioration (§10.4)', () => {
  it('a drop of one level is a notice; the same or a higher state is not', () => {
    expect(deterioration(sw('promising'), sw('possible'), 45)).toEqual({ kind: 'state-drop', from: 'promising', to: 'possible' });
    expect(deterioration(sw('possible'), sw('possible'), 45)).toBeNull();
    expect(deterioration(sw('possible'), sw('promising'), 45)).toBeNull();
  });
  it('the window falling below the minimum is a notice; already below, or exactly at it, is not', () => {
    expect(deterioration(sw('possible', 60), sw('possible', 30), 45)).toEqual({ kind: 'window-short', minutes: 30, minWindowMin: 45 });
    expect(deterioration(sw('possible', 60), sw('possible', null), 45)).toEqual({ kind: 'window-short', minutes: 0, minWindowMin: 45 });
    expect(deterioration(sw('possible', 30), sw('possible', 30), 45)).toBeNull();
    expect(deterioration(sw('possible', 60), sw('possible', 45), 45)).toBeNull();
  });
  it("Can't tell is its own notice, never a state drop; a Can't tell baseline gives none", () => {
    expect(deterioration(sw('possible'), sw('cant-tell'), 45)).toEqual({ kind: 'cant-tell' });
    expect(deterioration(sw('cant-tell'), sw('not-worth'), 45)).toBeNull();
  });
  it('property: a notice exactly when the rank falls or the window crosses the minimum', () => {
    const r = rng(7);
    const states = REC_STATE_ORDER.slice(1);
    for (let i = 0; i < 500; i++) {
      const a = states[Math.floor(r() * states.length)]!;
      const b = states[Math.floor(r() * states.length)]!;
      const wa = Math.floor(r() * 8) * 15;
      const wb = Math.floor(r() * 8) * 15;
      const got = deterioration(sw(a, wa), sw(b, wb), 45);
      const expected = REC_STATE_ORDER.indexOf(b) < REC_STATE_ORDER.indexOf(a) || (wa >= 45 && wb < 45);
      expect(got !== null).toBe(expected);
    }
  });
});

const opt = (o: Partial<RerouteOption> = {}): RerouteOption => ({
  siteId: 'alt', p: 0.3, pLow: 0.2, pEval: 0.25, evmMinutes: 60, confidence: 'moderate', driveMin: 60,
  arrivalMs: 1_000, windowStartMs: 2_000, ...o,
});
const current = opt({ siteId: 'cur', p: 0.1, pLow: 0.05, pEval: 0.08, evmMinutes: 20, driveMin: 60 });
const budget: RerouteBudget = { originalDriveMin: 120, addedSoFarMin: 0, suggested: [] };

describe('reroute suggestion (§10.4): every condition is required', () => {
  it('a clearly better, reachable alternative qualifies', () => {
    expect(rerouteBlocker(current, opt(), budget)).toBeNull();
    expect(rerouteSuggestion(current, [opt()], budget)).toEqual({ option: opt(), addedMin: 0 });
  });
  it.each([
    ['no window', { windowStartMs: null }, 'not reachable before its window starts'],
    ['arrives after its window starts', { arrivalMs: 2_001 }, 'not reachable before its window starts'],
    ['lower confidence', { confidence: 'low' as const }, 'lower confidence'],
    ['lower p_eval', { pEval: 0.07 }, 'lower drive-adjusted chance'],
    ['p_low not above p(current) and EVM not 30 min better', { pLow: 0.1, evmMinutes: 49 }, 'not clearly better'],
    ['adds more than half the remaining drive', { driveMin: 91 }, 'adds more than half the remaining drive'],
    ['no estimate', { p: null }, 'no estimate'],
  ])('%s blocks it', (_n, over, reason) => {
    expect(rerouteBlocker(current, opt(over), budget)).toBe(reason);
    expect(rerouteSuggestion(current, [opt(over)], budget)).toBeNull();
  });
  it('either branch of "clearly better" is enough: p_low above p(current), or EVM 30 min longer', () => {
    expect(rerouteBlocker(current, opt({ pLow: 0.11, evmMinutes: 20 }), budget)).toBeNull();
    expect(rerouteBlocker(current, opt({ pLow: 0.1, evmMinutes: 50 }), budget)).toBeNull();
  });
  it('exactly half the remaining drive is allowed; equal confidence and p_eval are allowed', () => {
    expect(rerouteBlocker(current, opt({ driveMin: 90 }), budget)).toBeNull();
    expect(rerouteBlocker(current, opt({ pEval: 0.08, confidence: 'moderate' }), budget)).toBeNull();
  });
  it('at most two suggestions per trip; repeating one already shown costs nothing', () => {
    const two = { ...budget, suggested: ['a', 'b'] };
    expect(rerouteBlocker(current, opt(), two)).toBe('two suggestions already made on this trip');
    expect(rerouteBlocker(current, opt({ siteId: 'b' }), two)).toBeNull();
  });
  it('total added driving stays within half the original drive', () => {
    expect(rerouteBlocker(current, opt({ driveMin: 80 }), { ...budget, addedSoFarMin: 41 })).toBe('trip would grow by more than half');
    expect(rerouteBlocker(current, opt({ driveMin: 80 }), { ...budget, addedSoFarMin: 40 })).toBeNull();
  });
  it('picks the highest p_eval, then the longer EVM; never the current destination', () => {
    const a = opt({ siteId: 'a', pEval: 0.3 });
    const b = opt({ siteId: 'b', pEval: 0.3, evmMinutes: 90 });
    expect(rerouteSuggestion(current, [a, b, { ...current, pEval: 0.9 }], budget)?.option.siteId).toBe('b');
  });
  it('property: any suggestion satisfies all five conditions and both caps', () => {
    const r = rng(11);
    const conf = ['low', 'moderate', 'high'] as const;
    const rnd = (id: string): RerouteOption => {
      const p = r() * 0.6;
      return { siteId: id, p, pLow: p * r(), pEval: p * (0.5 + r() / 2), evmMinutes: Math.floor(r() * 180), confidence: conf[Math.floor(r() * 3)]!, driveMin: 10 + Math.floor(r() * 200), arrivalMs: Math.floor(r() * 100), windowStartMs: r() < 0.1 ? null : Math.floor(r() * 120) };
    };
    for (let i = 0; i < 400; i++) {
      const cur = rnd('cur');
      const b: RerouteBudget = { originalDriveMin: 60 + Math.floor(r() * 200), addedSoFarMin: Math.floor(r() * 60), suggested: r() < 0.3 ? ['x', 'y'] : [] };
      const s = rerouteSuggestion(cur, Array.from({ length: 6 }, (_, k) => rnd(`s${k}`)), b);
      if (!s) continue;
      const a = s.option;
      expect(a.windowStartMs !== null && a.arrivalMs <= a.windowStartMs).toBe(true);
      expect(['low', 'moderate', 'high'].indexOf(a.confidence)).toBeGreaterThanOrEqual(['low', 'moderate', 'high'].indexOf(cur.confidence));
      expect(a.pEval!).toBeGreaterThanOrEqual(cur.pEval!);
      expect(a.pLow! > cur.p! || a.evmMinutes! >= cur.evmMinutes! + 30).toBe(true);
      expect(s.addedMin).toBeLessThanOrEqual(0.5 * cur.driveMin);
      expect(b.addedSoFarMin + Math.max(0, s.addedMin)).toBeLessThanOrEqual(0.5 * b.originalDriveMin);
      expect(b.suggested.length).toBeLessThan(2);
    }
  });
});

describe('wind chill (ECCC) and clothing bands', () => {
  it('matches the ECCC table: −20 °C at 30 km/h is −33, −10 °C at 20 km/h is −18', () => {
    const a = windChill(-20, 30);
    const b = windChill(-10, 20);
    expect(a.valid && Math.round(a.valueC)).toBe(-33);
    expect(b.valid && Math.round(b.valueC)).toBe(-18);
  });
  it('is undefined above 10 °C, under 5 km/h, or with a missing value; then the band uses the air temperature', () => {
    expect(windChill(10.1, 20)).toMatchObject({ valid: false, reason: 'too-warm' });
    expect(windChill(-5, 4.9)).toMatchObject({ valid: false, reason: 'too-calm' });
    expect(windChill(null, 20)).toMatchObject({ valid: false, reason: 'missing' });
    expect(windChill(10, 5).valid).toBe(true);
    expect(feelsLike(-5, windChill(-5, 2))).toBe(-5);
    expect(feelsLike(null, windChill(null, 2))).toBeNull();
  });
  it('band edges follow the ECCC categories', () => {
    expect([1, 0, -9, -10, -27, -28, -39, -40, -47, -48, -54, -55].map(clothingBand)).toEqual([
      'above-freezing', 'low', 'low', 'moderate', 'moderate', 'high', 'high', 'very-high', 'very-high', 'severe', 'severe', 'extreme',
    ]);
  });
  it('property: colder air or more wind never gives a warmer wind chill, and it is never above the air temperature', () => {
    const r = rng(3);
    for (let i = 0; i < 500; i++) {
      const t = 10 - r() * 50;
      const v = 5 + r() * 80;
      const w = windChill(t, v);
      const colder = windChill(t - r() * 5, v);
      const windier = windChill(t, v + r() * 20);
      if (!w.valid || !colder.valid || !windier.valid) throw new Error('expected valid');
      expect(colder.valueC).toBeLessThanOrEqual(w.valueC + 1e-9);
      expect(windier.valueC).toBeLessThanOrEqual(w.valueC + 1e-9);
      expect(w.valueC).toBeLessThanOrEqual(t);
    }
  });
});

describe('where to look', () => {
  it('the geometry reproduces §4.4: 6.7° of reach at a 5° horizon, 8.0° at 3°', () => {
    expect(reachDeg(5)).toBeCloseTo(6.7, 1);
    expect(reachDeg(3)).toBeCloseTo(8.0, 1);
    expect(elevationAt(reachDeg(5))).toBeCloseTo(5, 6);
  });
  it('table(Kp) + δ, linear between rows, null outside Kp 3–9', () => {
    expect(visibleLatitude(6)).toBe(56.5);
    expect(visibleLatitude(6.5)).toBe(54);
    expect(visibleLatitude(2.9)).toBeNull();
    expect(visibleLatitude(9.1)).toBeNull();
  });
  it('from Ontario the geomagnetic pole is a little east of true north', () => {
    const az = bearingDeg({ lat: 46.5, lon: -81 }, GEOMAGNETIC_NORTH_POLE);
    expect(az).toBeGreaterThan(0);
    expect(az).toBeLessThan(10);
    expect(compassWord(az)).toBe('north');
    expect(compassWord(350)).toBe('north');
    expect(compassWord(30)).toBe('north-northeast');
  });
  // 05:00Z on a December night is near magnetic midnight at 81° W (MLT penalty 0).
  const s = { lat: 46.5, lon: -81, mlat: 55.3, horizonDeg: 5, mltOffsetH: 0 };
  const at = Date.parse('2026-12-16T05:00:00Z');
  it('a site whose kpReq base equals the forecast sees the lower edge at its 5° horizon', () => {
    // mlat 55.3 − δ 1.5 = 53.8 lies between table(6) = 55 and table(7) = 50: base kpReq 6.24.
    const l = whereToLook({ site: s, kp: 6.24, atMs: at });
    expect(l.kind).toBe('number');
    if (l.kind === 'number') expect(l.elevationDeg).toBeCloseTo(5, 1);
  });
  it('more activity raises the edge; enough puts it overhead; missing inputs say so instead of a number', () => {
    const lo = whereToLook({ site: s, kp: 5, atMs: at });
    const hi = whereToLook({ site: s, kp: 7, atMs: at });
    expect(lo.kind === 'number' && hi.kind === 'number' && hi.elevationDeg > lo.elevationDeg).toBe(true);
    expect(lo.kind === 'number' && lo.belowHorizon).toBe(true); // Kp 5 is below this site's kpReq of 6.24
    expect(hi.kind === 'number' && hi.belowHorizon).toBe(false);
    expect(whereToLook({ site: s, kp: 9, atMs: at }).kind).toBe('overhead');
    expect(whereToLook({ site: s, kp: null, atMs: at })).toMatchObject({ kind: 'unknown', reason: 'no activity forecast for the window' });
    expect(whereToLook({ site: { ...s, mlat: null }, kp: 5, atMs: at }).kind).toBe('unknown');
    expect(whereToLook({ site: s, kp: 2, atMs: at }).kind).toBe('unknown');
  });
  it('away from magnetic midnight the oval sits farther north, so the edge is lower', () => {
    const midnight = whereToLook({ site: s, kp: 6, atMs: at });
    const evening = whereToLook({ site: s, kp: 6, atMs: Date.parse('2026-12-15T22:00:00Z') });
    expect(midnight.kind === 'number' && evening.kind === 'number' && evening.elevationDeg < midnight.elevationDeg).toBe(true);
  });
});

describe('device alert threshold', () => {
  const origin = { lat: 43.65, lon: -79.38 };
  const near = site({ id: 'near', lat: 44.0, lon: -79.4, mlat: 53.0, bortleEst: 2 });
  const north = site({ id: 'north', lat: 46.5, lon: -81.0, mlat: 55.3, bortleEst: 2 });
  it('is the lowest kpReq at magnetic midnight among sites within the max drive', () => {
    expect(kpReqAtMagneticMidnight(north)).toBeCloseTo(6.24, 6); // dark sky, Bortle 2: no penalty
    expect(alertThreshold([near, north], origin, 480)).toEqual({ kp: 6.24, siteId: 'north' });
    const nearKp = kpReqAtMagneticMidnight(near)!;
    expect(alertThreshold([near, north], origin, straightLineDrive(origin, near).minutes)).toEqual({ kp: Math.round(nearKp * 100) / 100, siteId: 'near' });
  });
  it('adds the light-pollution and open-water terms, skips sites without a magnetic latitude, null when none is in range', () => {
    expect(kpReqAtMagneticMidnight({ ...north, bortleEst: 6 })).toBeCloseTo(6.24 + 0.67, 6);
    expect(kpReqAtMagneticMidnight({ ...north, openWaterNorth: true, horizonDeg: 3 })).toBeCloseTo(6.24 - 0.33, 6);
    expect(kpReqAtMagneticMidnight({ ...north, mlat: null })).toBeNull();
    expect(alertThreshold([north], origin, 30)).toBeNull();
    const closed = { ...north, access: { ...north.access, status: 'posted-hours-closed-at-night' as const } };
    expect(alertThreshold([closed], origin, 480)).toBeNull(); // never the recommendation, so never the threshold
    const permit = { ...north, access: { ...north.access, status: 'permit-required' as const } };
    expect(alertThreshold([permit], origin, 480)).toBeNull(); // excluded like reroutes
  });
  it('property: a longer max drive never raises the threshold', () => {
    const r = rng(5);
    const sites = Array.from({ length: 30 }, (_, i) => site({ id: `s${i}`, lat: 42 + r() * 8, lon: -84 + r() * 8, mlat: 51 + r() * 9, bortleEst: Math.floor(r() * 9) }));
    let prev = Infinity;
    for (let d = 30; d <= 480; d += 30) {
      const t = alertThreshold(sites, origin, d)?.kp ?? Infinity;
      expect(t).toBeLessThanOrEqual(prev);
      prev = t;
    }
  });
});
