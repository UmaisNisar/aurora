import { describe, expect, it } from 'vitest';
import { evaluate, evaluateSite, straightLineDrive, OBSERVED_ACTIVITY_RISK, OBSERVED_SKY_RISK, LONG_DRIVE_RISK, LIGHT_POLLUTION_RISK } from '../index.ts';
import type { Bundle, Site, SiteEvaluation, TripPrefs } from '../types/index.ts';
import { BLOCKS, NOW, SLOTS, act, bundle, prefs, prov, rng, site, sky, withSkyExtras } from './testBundle.ts';

// core's tsconfig has no DOM/Node libs (purity); tests reach the runtime's console/clock explicitly.
const { console, performance } = globalThis as unknown as { console: { log(...a: unknown[]): void }; performance: { now(): number } };
const MIN = 60_000;
const now = new Date(NOW);
const run = (b: Bundle, p: TripPrefs = prefs(), s: Site = b.sites[0]!, t = now): SiteEvaluation =>
  evaluateSite(b, s, straightLineDrive(p.origin, s), p, t);
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

function expectCantTell(e: SiteEvaluation, reason: RegExp) {
  expect(e.state).toBe('cant-tell');
  expect([e.p, e.pLow, e.pHigh, e.pEval, e.evmMinutes]).toEqual([null, null, null, null, null]);
  expect(e.stateReasons[0]).toMatch(reason);
}

describe("Can't tell yet: never a number from missing or stale inputs", () => {
  it('no activity forecast at all', () => expectCantTell(run(bundle({ gfz: [], swpc: null })), /No usable activity forecast/));
  it('GFZ and SWPC both past their hard limits', () =>
    expectCantTell(run(bundle({ provOver: { 'p-gfz': { issuedAt: hoursAgo(13) }, 'p-swpc': { issuedAt: hoursAgo(25) } } })), /No usable activity forecast/));
  it('every cloud run past its hard limit', () =>
    expectCantTell(run(bundle({ provOver: { 'p-gem': { issuedAt: hoursAgo(19) }, 'p-gfs': { issuedAt: hoursAgo(19) } } })), /No usable cloud forecast/));
  it('scenario whose provenance is missing from the bundle', () =>
    expectCantTell(run(bundle({ sites: [site({ sky: { scenarios: [sky('gem', 'deterministic', 0, 'p-nowhere')] } })] })), /No usable cloud forecast/));
  it('site.mlat is null', () => expectCantTell(run(bundle({ sites: [site({ mlat: null })] })), /magnetic latitude/));
  it('a live bundle past 3 h', () => {
    const b = bundle({ over: { mode: 'live', issuedAt: hoursAgo(3.5) } });
    expectCantTell(run(b), /old/);
    expect(evaluate(b, prefs(), now).appState).toBe('stale');
  });
  it('beyond 72 h is "too far ahead"', () => {
    const e = run(bundle(), prefs({ earliestDeparture: new Date(now.getTime() + 73 * 3_600_000).toISOString() }));
    expectCantTell(e, /Too far ahead/);
    expect(e.regime).toBe('beyond');
  });
});

describe('caps and honesty flags', () => {
  it('GFZ missing (stale): SWPC only, capped at Conditions developing, confidence Low', () => {
    const e = run(bundle({ provOver: { 'p-gfz': { issuedAt: hoursAgo(13) } } }));
    expect(e.state).toBe('developing');
    expect(e.flags).toContain('gfz-missing');
    expect(e.confidence.level).toBe('low');
    expect(e.p).not.toBeNull();
  });
  it('observed activity: one deterministic member, flagged, with the stated risk', () => {
    const b = bundle({ gfz: [], swpc: null, extraProv: [prov('p-obs', 'activity', { origin: 'observed' })] });
    b.activity.scenarios.push(act('observed', 'observed', 'gfz-definitive', 9, 'p-obs'));
    const e = run(b);
    expect(e.flags).toContain('reconstructed-activity');
    expect(e.risks.map((r) => r.text)).toContain(OBSERVED_ACTIVITY_RISK);
    expect(e.risks.find((r) => r.text === OBSERVED_ACTIVITY_RISK)!.provenanceIds).toEqual(['p-obs']);
    expect(e.confidence.level).toBe('low');
  });
  it('observed sky: same treatment', () => {
    const b = bundle({ extraProv: [prov('p-era5', 'sky', { origin: 'observed' })], sites: [site({ sky: { scenarios: [sky('era5', 'observed', 0, 'p-era5')] } })] });
    const e = run(b);
    expect(e.flags).toContain('reconstructed-sky');
    expect(e.risks.map((r) => r.text)).toContain(OBSERVED_SKY_RISK);
  });
  it('reconstructed provenance in a forecast role surfaces in risks', () => {
    const e = run(bundle({ provOver: { 'p-gem': { origin: 'reconstructed' } } }));
    expect(e.risks.some((r) => r.provenanceIds.includes('p-gem') && /reconstructed/.test(r.text))).toBe(true);
  });
  it('unassessed light pollution is said plainly and widens the range', () => {
    const lit = run(bundle({ sites: [site({ bortleEst: null })] }), prefs(), site({ bortleEst: null }));
    expect(lit.risks.map((r) => r.text)).toContain(LIGHT_POLLUTION_RISK);
    expect(lit.flags).toContain('light-pollution-unassessed');
  });
});

describe('persistence: correlated slots are not multiplied (§8.1)', () => {
  it('3 of 10 GFZ members reach all night, SWPC does not, all clear → p = 0.24 = per-slot value', () => {
    const e = run(bundle({ gfz: [9, 9, 9, 0, 0, 0, 0, 0, 0, 0], swpc: 0 }));
    const v = e.slots.filter((s) => s.inWindow).map((s) => s.visibility);
    expect(v.length).toBeGreaterThan(10);
    for (const x of v) expect(x).toBeCloseTo(0.24, 9);
    expect(e.p).toBeCloseTo(0.24, 9);
    expect(e.p!).toBeLessThan(1 - (1 - 0.24) ** 2);
  });
});

describe('timing and window (§10.1)', () => {
  it('arrival = departure + 1.15 × drive + 10 min; leave-by = window start − 1.15 × drive − 25 min', () => {
    const p = prefs({ origin: { lat: 45.5, lon: -80.5 } }); // ≈ 2 h
    const e = run(bundle(), p);
    const d = e.drive.minutes;
    expect(Date.parse(e.arrival) - Date.parse(e.departure)).toBeCloseTo((1.15 * d + 10) * MIN, -2);
    expect(Date.parse(e.leaveBy!)).toBe(Math.max(Date.parse(e.departure), Date.parse(e.window!.start) - (1.15 * d + 25) * MIN));
    expect(Date.parse(e.window!.start)).toBeGreaterThanOrEqual(Date.parse(e.arrival) + 15 * MIN);
  });
  it('window: on the 30-min grid, ≥ 30 min, no dead middle; a separate run is the second chance', () => {
    // Activity only in blocks 1 and 3 (00:00–03:00Z and 06:00–09:00Z): two separate runs.
    const kp = Array.from({ length: BLOCKS }, (_, b) => (b === 1 || b === 3 ? 9 : 0));
    const e = run(bundle({ gfz: Array(10).fill(kp), swpc: kp }));
    const w = e.window!;
    expect(w.minutes).toBeGreaterThanOrEqual(30);
    expect((Date.parse(w.start) - Date.parse(NOW)) % (30 * MIN)).toBe(0);
    expect(w.minutes % 30).toBe(0);
    const inWin = e.slots.filter((s) => s.inWindow);
    const max = Math.max(...e.slots.map((s) => s.visibility));
    for (const s of inWin) expect(s.visibility).toBeGreaterThanOrEqual(0.5 * max);
    expect(inWin.length * 30).toBe(w.minutes);
    expect(e.secondChance).not.toBeNull();
    expect(Date.parse(e.secondChance!.start) >= Date.parse(w.end) || Date.parse(e.secondChance!.end) <= Date.parse(w.start)).toBe(true);
  });
  it("respects the user's latest local hour (Intl, America/Toronto)", () => {
    const e = run(bundle(), prefs({ latestLocalHour: 23 }));
    expect(e.window!.end).toBe('2026-12-16T04:00:00.000Z'); // 23:00 EST
    expect(e.slots.filter((s) => s.visibility > 0 && Date.parse(s.time) >= Date.parse('2026-12-16T04:00:00Z'))).toEqual([]);
  });
});

describe('long drives (§10.2)', () => {
  it('T > 2 h at Low confidence is capped at Possible and carries the check-again note', () => {
    const e = run(bundle(), prefs({ origin: { lat: 44.0, lon: -79.5 } })); // ≈ 4 h, no climatology → Low
    expect(e.drive.minutes / 60).toBeGreaterThan(2);
    expect(e.state).toBe('possible');
    expect(e.caps.join(' ')).toMatch(/Long drive/);
    expect(e.risks.map((r) => r.text)).toContain(LONG_DRIVE_RISK);
  });
  it('disabled Strong/Exceptional show as Promising with the reason', () => {
    const s = withSkyExtras(site());
    const e = run(bundle({ climAct: Array(20).fill(1), sites: [s] }), prefs(), s);
    expect(e.confidence.level).toBe('high');
    expect(e.state).toBe('promising');
    expect(e.stateReasons).toContain('Higher ratings are switched off until the visibility model is upgraded');
  });
});

// ─── Monotonicity properties ─────────────────────────────────────────────────────────────────
function randomBundle(r: () => number): Bundle {
  const kp = () => Array.from({ length: BLOCKS }, () => Math.round(r() * 27) / 3);
  const cloud = () => Array.from({ length: SLOTS }, () => Math.round(r() * 100));
  const s = site({ mlat: 52 + r() * 8, bortleEst: 1 + Math.floor(r() * 6), sky: { scenarios: [sky('gem', 'deterministic', cloud(), 'p-gem'), sky('gfs', 'deterministic', cloud(), 'p-gfs'), ...Array.from({ length: 5 }, (_, i) => sky(`ens-${i}`, 'ensemble', cloud(), 'p-ens')), ...Array.from({ length: 4 }, (_, i) => sky(`csky-${i}`, 'climatology', cloud(), 'p-csky'))] } });
  return bundle({ gfz: Array.from({ length: 10 }, kp), swpc: kp(), climAct: Array.from({ length: 8 }, () => Math.round(r() * 15) / 3), sites: [s] });
}

describe('monotonicity (property tests)', () => {
  const CASES = 150;
  it('more cloud never raises p', () => {
    for (let seed = 1; seed <= CASES; seed++) {
      const r = rng(seed);
      const b = randomBundle(r);
      const before = run(b).p!;
      const scen = b.sites[0]!.sky.scenarios[Math.floor(r() * b.sites[0]!.sky.scenarios.length)]!;
      const i0 = Math.floor(r() * SLOTS);
      for (let i = i0; i < Math.min(SLOTS, i0 + 12); i++) {
        const add = Math.round(r() * 60);
        const up = (a: (number | null)[] | null) => { if (a && a[i] != null) a[i] = Math.min(100, a[i]! + add); };
        up(scen.total); up(scen.low);
      }
      expect(run(b).p!, `seed ${seed}`).toBeLessThanOrEqual(before + 1e-12);
    }
  });
  it('more deterministic cloud never raises p when the ensemble is present (runs with cloud layers)', () => {
    // Raising a layered run's total cloud (layers unchanged) must not clear the ensemble members (§6, m1).
    for (let seed = 1; seed <= CASES; seed++) {
      const r = rng(seed);
      const b = randomBundle(r);
      const det = b.sites[0]!.sky.scenarios.filter((s) => s.kind === 'deterministic');
      for (const d of det) {
        d.low = d.total.map((t) => (t == null ? null : Math.round(t * r() * 0.6)));
        d.mid = d.total.map((t) => (t == null ? null : Math.round(t * r() * 0.6)));
        d.high = d.total.map((t) => (t == null ? null : Math.round(t * r())));
      }
      const before = run(b).p!;
      const d = det[Math.floor(r() * det.length)]!;
      const i0 = Math.floor(r() * SLOTS);
      for (let i = i0; i < Math.min(SLOTS, i0 + 12); i++) if (d.total[i] != null) d.total[i] = Math.min(100, d.total[i]! + Math.round(r() * 60));
      expect(run(b).p!, `seed ${seed}`).toBeLessThanOrEqual(before + 1e-12);
    }
  });
  it('a higher kpReq (lower mlat, more light pollution) never raises p', () => {
    for (let seed = 1; seed <= CASES; seed++) {
      const r = rng(seed);
      const b = randomBundle(r);
      const s = b.sites[0]!;
      const before = run(b, prefs(), s).p!;
      const harder = { ...s, mlat: s.mlat! - r() * 3, bortleEst: Math.min(9, s.bortleEst! + Math.floor(r() * 3)) };
      expect(run(b, prefs(), harder).p!, `seed ${seed}`).toBeLessThanOrEqual(before + 1e-12);
    }
  });
  it('a later departure never adds visible minutes before arrival', () => {
    for (let seed = 1; seed <= CASES; seed++) {
      const r = rng(seed);
      const b = randomBundle(r);
      const dep = new Date(now.getTime() + Math.floor(r() * 20) * 30 * MIN).toISOString();
      const e = run(b, prefs({ earliestDeparture: dep }));
      if (e.state === 'cant-tell') continue;
      const limit = Date.parse(e.arrival) + 15 * MIN;
      const before = e.slots.filter((s) => Date.parse(s.time) < limit);
      expect(before.every((s) => s.visibility === 0 && !s.inWindow && !s.inSecondChance), `seed ${seed}`).toBe(true);
      if (e.window) expect(Date.parse(e.window.start)).toBeGreaterThanOrEqual(limit);
    }
  });
});

describe('evaluate()', () => {
  it('ranks, splits out-of-range sites, and sets the app state', () => {
    const near = site({ id: 'near' });
    const far = site({ id: 'far', lat: 50, lon: -81 });
    const quiet = evaluate(bundle({ gfz: Array(10).fill(0), swpc: 0, sites: [near, far] }), prefs({ maxDriveMin: 120 }), now);
    expect(quiet.outOfRange.map((o) => o.siteId)).toEqual(['far']);
    expect(quiet.appState).toBe('quiet');
    const good = evaluate(bundle({ sites: [near] }), prefs(), now);
    expect(good.appState).toBe('opportunity');
    expect(good.best?.siteId).toBe('near');
  });
  it('40 sites × ~70 activity × ~85 sky scenarios stays fast', () => {
    const r = rng(7);
    const kp = () => Array.from({ length: BLOCKS }, () => Math.round(r() * 27) / 3);
    const cloud = () => Array.from({ length: SLOTS }, () => Math.round(r() * 100));
    const sites = Array.from({ length: 40 }, (_, k) => site({
      id: `s${k}`, lat: 44 + r() * 6, lon: -84 + r() * 6, mlat: 53 + r() * 6, bortleEst: k % 3 ? 2 : null,
      sky: { scenarios: [sky('gem', 'deterministic', cloud(), 'p-gem'), sky('gfs', 'deterministic', cloud(), 'p-gfs'),
        ...Array.from({ length: 51 }, (_, i) => sky(`ens-${i}`, 'ensemble', cloud(), 'p-ens')),
        ...Array.from({ length: 30 }, (_, i) => sky(`csky-${i}`, 'climatology', cloud(), 'p-csky'))] },
    }));
    const b = bundle({ gfz: Array.from({ length: 10 }, kp), swpc: kp(), climAct: Array.from({ length: 60 }, () => Math.round(r() * 15) / 3), sites });
    const p = prefs({ origin: { lat: 46, lon: -81 } });
    evaluate(b, p, now); // warm-up
    const t0 = performance.now();
    const res = evaluate(b, p, now);
    const ms = performance.now() - t0;
    console.log(`evaluate(): ${res.ranked.length} sites in ${ms.toFixed(1)} ms`);
    expect(res.ranked.length).toBe(40);
    expect(ms).toBeLessThan(1500); // generous CI bound; the measured figure is reported separately
  });
});
