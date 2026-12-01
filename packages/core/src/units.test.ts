import { describe, expect, it } from 'vitest';
import { M0, approxMlt, darkClass, decideState, formatDuration, formatReachability, kpReqV0, moonClass, reachabilityTable, roundToCell, straightLineDrive } from './index.ts';
import { mltPenalty, skyPenalty } from './visibility/kpReq.ts';
import { combine, dedupe, pair, setBit, words } from './probability/pairing.ts';
import { disputedSlots, isClear, selectSky } from './probability/scenarios.ts';
import { site, sky } from './engine/testBundle.ts';
import { REC_STATE_ORDER, type RecState } from './types/index.ts';
import type { PolicyInput } from './ranking/policy.ts';

// core's tsconfig has no DOM/Node libs (purity); tests reach the runtime's console/clock explicitly.
const { console } = globalThis as unknown as { console: { log(...a: unknown[]): void } };
const r = (s: RecState) => REC_STATE_ORDER.indexOf(s);

describe('kpReq-v0 (§4.2–4.3)', () => {
  it('inverts the table with δ and interpolates linearly', () => {
    expect(kpReqV0.base(55.3, 1.5).kp).toBeCloseTo(6 + 1.2 / 5, 6); // 53.8 → between Kp 6 (55°) and 7 (50°)
    expect(kpReqV0.base(60, 1.5).kp).toBeCloseTo(4.25, 6); // 58.5 → between Kp 4 (59°) and 5 (57°), prior extension
    expect(kpReqV0.base(56.5, 1.5).kp).toBeCloseTo(6, 6);
  });
  it('clamps poleward sites to Kp 3 with a flag, and gives null equatorward of table(9) + δ', () => {
    expect(kpReqV0.base(63, 1.5)).toEqual({ kp: 3, outsideModelRange: true });
    expect(kpReqV0.base(41.4, 1.5)).toEqual({ kp: null, outsideModelRange: false });
    expect(kpReqV0.base(41.5, 1.5).kp).toBeCloseTo(9, 6);
  });
  it('one sky penalty, stacked, capped at +1.0; open water subtracts before the cap', () => {
    const facts = { mlat: 55, lon: -81, bortleEst: 6, openWaterNorth: false, horizonDeg: 3 };
    const twilightBright = { utcHoursMid: 5, dark: 'twilight-dark' as const, moon: 'bright' as const };
    expect(skyPenalty(facts, twilightBright, 0.67)).toBe(1.0);
    expect(skyPenalty({ ...facts, openWaterNorth: true }, { ...twilightBright, dark: 'fully-dark' }, 0)).toBeCloseTo(0.34, 6);
    expect(skyPenalty(facts, { utcHoursMid: 5, dark: 'fully-dark', moon: 'some' }, 0.33)).toBeCloseTo(0.66, 6);
  });
  it('the open-water bonus needs openWaterNorth AND a horizon of 3° or less', () => {
    const slot = { utcHoursMid: 5, dark: 'fully-dark' as const, moon: 'some' as const };
    const f = { mlat: 55, lon: -81, bortleEst: 2, openWaterNorth: true };
    expect(skyPenalty({ ...f, horizonDeg: 3 }, slot, 0)).toBeCloseTo(0, 9);
    expect(skyPenalty({ ...f, horizonDeg: 5 }, slot, 0)).toBeCloseTo(0.33, 9);
  });
  it('MLT ≈ local mean solar time, with 0 / 0.33 / 0.67 bands', () => {
    expect(approxMlt(5, -81)).toBeCloseTo(23.6, 6); // 5 h UT − 5.4 h, wrapped
    expect([mltPenalty(23.6), mltPenalty(20), mltPenalty(4), mltPenalty(12)]).toEqual([0, 0.33, 0.33, 0.67]);
  });
  it('null Bortle uses 0.33 for the point value', () => {
    const slot = { utcHoursMid: 5, dark: 'fully-dark' as const, moon: 'negligible' as const };
    expect(kpReqV0.slotPenalty({ mlat: 55, lon: -81, bortleEst: null, openWaterNorth: false, horizonDeg: 5 }, slot)).toBeCloseTo(0.33, 6);
  });
});

describe('darkness and moon classes (§7)', () => {
  it('darkness gates at −12° and −18°', () => {
    expect([darkClass(-11.9), darkClass(-12), darkClass(-17.9), darkClass(-18)]).toEqual(['not-dark', 'twilight-dark', 'twilight-dark', 'fully-dark']);
  });
  it('moon classes partition every case', () => {
    expect(moonClass(0.9, -1)).toBe('negligible');
    expect(moonClass(0.2, 40)).toBe('negligible');
    expect(moonClass(0.7, 11)).toBe('bright');
    expect(moonClass(0.7, 9)).toBe('some');
    expect(moonClass(0.5, 40)).toBe('some');
  });
});

describe('geo', () => {
  it('straight-line drive = km × 1.25 / 75 km/h, labelled as not a route', () => {
    const d = straightLineDrive({ lat: 43.65, lon: -79.38 }, { lat: 46.49, lon: -80.99 }); // Toronto → Sudbury
    expect(d.method).toBe('straight-line');
    expect(d.minutes).toBe(Math.round(((d.distanceKm * 1.25) / 75) * 60));
    expect(d.label).toMatch(/^≈\d+ h( \d+ min)? \(straight-line estimate, not a route\)$/);
    expect(formatDuration(190)).toBe('3 h 10 min');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(120)).toBe('2 h');
  });
  it('rounds the origin to the centre of its 0.05° cell', () => {
    expect(roundToCell({ lat: 43.6532, lon: -79.3832 })).toEqual({ lat: 43.65, lon: -79.4 });
    expect(roundToCell({ lat: 44.374, lon: -79.326 })).toEqual({ lat: 44.35, lon: -79.35 });
    expect(Object.is(roundToCell({ lat: -0.01, lon: 0.01 }).lat, 0)).toBe(true);
  });
});

describe('sky scenarios (§6)', () => {
  it('ceff = max(low, mid, 0.5·high); ENS members scaled by the deterministic layer ratio; disputed > 40 points', () => {
    const gem = { ...sky('gem', 'deterministic', 20, 'p'), total: Array(72).fill(40), high: Array(72).fill(36) }; // ceff 20, ratio 0.5
    const gfs = { ...sky('gfs', 'deterministic', 65, 'p'), total: Array(72).fill(65) }; // ceff 65, ratio 1
    const ens = sky('ens-0', 'ensemble', 40, 'p'); // total 40 → 40 × mean(0.5, 1) = 30 → clear
    const zero = { ...sky('z', 'deterministic', 0, 'p'), total: Array(72).fill(0) };
    const sel = selectSky(site({ sky: { scenarios: [gem, gfs, ens] } }), 72, () => true, [10]);
    expect(sel.det[0]!.ceff[10]).toBe(20);
    expect(sel.ens[0]!.ceff[10]).toBeCloseTo(30, 9);
    expect(isClear(sel.ens[0]!, 10, 30)).toBe(true);
    expect(disputedSlots(sel.det, 72)[10]).toBe(true); // 65 − 20 = 45
    const zsel = selectSky(site({ sky: { scenarios: [zero, ens] } }), 72, () => true, [10]);
    expect(zsel.ens[0]!.ceff[10]).toBe(40); // total_det = 0 → ratio 1
    // Duplicate ids: each reference run still uses its own arrays.
    const dup = selectSky(site({ sky: { scenarios: [gem, { ...gfs, id: 'gem' }, ens] } }), 72, () => true, [10]);
    expect(dup.ens[0]!.ceff[10]).toBeCloseTo(30, 9);
  });
});

describe('pairing (§8.2)', () => {
  it('perfectly persistent scenarios give p equal to the per-slot value, never 1 − Π(1 − p)', () => {
    const n = 20;
    const full = new Uint32Array(words(n));
    for (let i = 0; i < n; i++) setBit(full, i);
    const none = new Uint32Array(words(n));
    // 3 of 10 activity members reach in every slot; all sky members clear.
    const act = dedupe([...Array(3).fill(full), ...Array(7).fill(none)], Array(10).fill(0.1));
    const sky = dedupe([full, full], [0.5, 0.5]);
    const c = combine(pair([act, []], [sky, []], n), [1, 0], [1, 0], 0.5, 30);
    expect(c.p).toBeCloseTo(0.3, 9);
    expect(Math.max(...c.v)).toBeCloseTo(0.3, 9);
    expect(c.evm).toBeCloseTo(0.3 * n * 30 * 0.5, 9);
  });
});

describe('policy-v0 (§10.2)', () => {
  const strong: PolicyInput = { pEval: 0.6, evm: 120, windowMin: 120, confidence: 'high', driveH: 1, leadH: 3, developing: true, gfzMissing: false, notReachableByModel: false };
  it('Strong and Exceptional are disabled and shown as Promising with the stated reason', () => {
    const d = decideState(strong);
    expect(d.policyState).toBe('exceptional');
    expect(d.state).toBe('promising');
    expect(d.caps).toContain('Higher ratings are switched off until the visibility model is upgraded');
  });
  it('T > 2 h needs Moderate confidence for Promising', () => {
    expect(decideState({ ...strong, driveH: 2.5, confidence: 'low' }).state).toBe('possible');
    expect(decideState({ ...strong, driveH: 2.5, confidence: 'moderate' }).state).toBe('promising');
    expect(decideState({ ...strong, driveH: 2, confidence: 'low' }).state).toBe('promising');
  });
  it('T > 4 h also needs lead ≤ 12 h', () => {
    const d = decideState({ ...strong, driveH: 4.5, leadH: 13 });
    expect(d.state).toBe('possible');
    expect(d.caps).toContain('Long drive: the evidence this far ahead is not strong enough');
    expect(decideState({ ...strong, driveH: 4.5, leadH: 12 }).state).toBe('promising');
  });
  it('§15.11 no climatology and lead > 24 h caps at Possible; ≤ 24 h or with climatology does not', () => {
    const d = decideState({ ...strong, noClimatology: true, leadH: 24.5 });
    expect(d.state).toBe('possible');
    expect(d.caps).toContain('Too far ahead to rate higher without a historical baseline');
    expect(decideState({ ...strong, noClimatology: true, leadH: 24 }).state).toBe('promising');
    expect(decideState({ ...strong, noClimatology: false, leadH: 30 }).state).toBe('promising');
  });
  it('GFZ missing caps at Conditions developing; unreachable sites at Not worth the trip', () => {
    expect(decideState({ ...strong, gfzMissing: true }).state).toBe('developing');
    expect(decideState({ ...strong, notReachableByModel: true }).state).toBe('not-worth');
  });
  it('rows: Possible needs EVM ≥ 10; Developing only from the activity/watch rule', () => {
    expect(decideState({ ...strong, pEval: 0.15, evm: 9 }).state).toBe('developing');
    expect(decideState({ ...strong, pEval: 0.15, evm: 9, developing: false }).state).toBe('not-worth');
    expect(decideState({ ...strong, pEval: 0.15, evm: 10 }).state).toBe('possible');
  });
});

describe('reachability (§10.2)', () => {
  const table = reachabilityTable({ withClimatology: true });
  const shipping = reachabilityTable({ withClimatology: false });
  it('WITH climatology: Promising is reachable for every T ≤ 6 h at lead ≤ 12 h; Strong for T ≤ 4 h at lead ≤ 12 h', () => {
    const cells = table.filter((c) => c.arrivable && c.leadH <= 12);
    expect(cells.length).toBeGreaterThan(10);
    for (const c of cells) {
      if (c.driveH <= 6) expect(r(c.best!), `T=${c.driveH} L=${c.leadH}`).toBeGreaterThanOrEqual(r('promising'));
      if (c.driveH <= 4) expect(r(c.best!), `T=${c.driveH} L=${c.leadH}`).toBeGreaterThanOrEqual(r('strong'));
    }
  });
  it('Exceptional is impossible beyond 6 h lead; nothing shown above Promising', () => {
    for (const c of table.filter((x) => x.arrivable)) {
      if (c.leadH > 6) expect(c.best).not.toBe('exceptional');
      expect(r(c.shown!)).toBeLessThanOrEqual(r('promising'));
    }
    console.log(`\nReachability WITH climatology (policy-v0, m0; best→shown, p_eval):\n${formatReachability(table)}`);
    console.log(`\nReachability WITHOUT climatology (Phase 1 shipping config):\n${formatReachability(shipping)}`);
  });
  it('WITHOUT climatology (shipping): T > 2 h can never be Promising (Low cap); T ≤ 2 h can', () => {
    for (const c of shipping.filter((x) => x.arrivable)) {
      expect(c.confidence).toBe('low');
      if (c.driveH > 2) expect(r(c.shown!), `T=${c.driveH} L=${c.leadH}`).toBeLessThan(r('promising'));
    }
    expect(shipping.find((c) => c.driveH === 2 && c.leadH === 3)!.shown).toBe('promising');
    for (const c of shipping.filter((x) => x.arrivable && x.leadH > 24)) expect(r(c.shown!)).toBeLessThanOrEqual(r('possible'));
  });
  it('uses the configured λ priors', () => {
    const c = table.find((x) => x.driveH === 1 && x.leadH === 12)!;
    expect(c.p).toBeCloseTo((1 - M0.lambdaAct[1]![1]) * (1 - M0.lambdaSky[0]![1]), 9);
  });
});
