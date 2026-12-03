// Direct assertions for the review items: role-based freshness, nowcast persistence, DST, range values,
// p_eval slide, λ weighting, confidence factors, caps and the contract additions.
import { describe, expect, it } from 'vitest';
import { evaluate, evaluateSite, straightLineDrive } from '../index.ts';
import type { Bundle, Site, SiteEvaluation, TripPrefs } from '../types/index.ts';
import { NOW, act, bundle, prefs, prov, site, sky, withSkyExtras } from './testBundle.ts';

const MIN = 60_000;
const run = (b: Bundle, p: TripPrefs = prefs(), s: Site = b.sites[0]!, t = new Date(NOW)): SiteEvaluation =>
  evaluateSite(b, s, straightLineDrive(p.origin, s), p, t);
const before = (ref: string, min: number) => new Date(Date.parse(ref) - min * MIN).toISOString();
const score = (e: SiteEvaluation, name: string) => e.confidence.factors.find((f) => f.name === name)?.score;
const margin = (p: number, n = 11) => 1.96 * Math.sqrt((p * (1 - p)) / n);
const climSite = () => withSkyExtras(site()); // 10 clear ENS members + 10 cloudy sky-climatology members
const climBundle = (o: Parameters<typeof bundle>[0] = {}) => bundle({ climAct: Array(20).fill(1), sites: [climSite()], ...o });

describe('role-based freshness and non-forecast origins (review item 1)', () => {
  const FORECAST = ['p-gfz', 'p-swpc', 'p-gem', 'p-gfs', 'p-ens'];
  it('reconstructed/observed forecast roles with no timestamps → Can\'t tell, never High', () => {
    const e = run(climBundle({ provOver: Object.fromEntries(FORECAST.map((id) => [id, { origin: 'reconstructed', issuedAt: null, retrievedAt: null }])) }), prefs(), climSite());
    expect(e.state).toBe('cant-tell');
    expect(e.p).toBeNull();
  });
  it('reconstructed activity/sky in a forecast role: flags, risk items and Low cap even when dated', () => {
    const e = run(climBundle({ provOver: { 'p-gfz': { origin: 'reconstructed' }, 'p-gem': { origin: 'observed' } } }), prefs(), climSite());
    expect(e.flags).toEqual(expect.arrayContaining(['reconstructed-activity', 'reconstructed-sky']));
    expect(e.confidence.level).toBe('low');
    expect(e.risks.some((r) => r.provenanceIds.includes('p-gfz') && /reconstructed/.test(r.text))).toBe(true);
    expect(e.risks.some((r) => r.provenanceIds.includes('p-gem') && /observed/.test(r.text))).toBe(true);
  });
  it('archived-forecast is aged by issuedAt only; a genuine forecast issued after now is stale', () => {
    const archived = run(bundle({ provOver: { 'p-gfz': { origin: 'archived-forecast', issuedAt: before(NOW, 120), retrievedAt: '2026-12-20T00:00:00Z' } } }));
    expect(archived.flags).not.toContain('reconstructed-activity');
    expect(archived.freshness.find((f) => f.provenanceId === 'p-gfz')!.status).toBe('fresh');
    const noIssue = run(bundle({ provOver: { 'p-gfz': { origin: 'archived-forecast', issuedAt: null }, 'p-swpc': { origin: 'archived-forecast', issuedAt: null } } }));
    expect(noIssue.state).toBe('cant-tell');
    const future = run(bundle({ provOver: { 'p-gem': { issuedAt: '2026-12-15T22:00:00Z' }, 'p-gfs': { issuedAt: '2026-12-15T22:00:00Z' } } }));
    expect(future.state).toBe('cant-tell');
  });
  it('an unused Hp30 observation is not judged in the short-range regime (item 3)', () => {
    const b = bundle({ extraProv: [prov('p-hp30', 'nowcast', { issuedAt: before(NOW, 15) })] });
    b.activity.observedRecent.push({ time: before(NOW, 15), kp: 2, index: 'Hp30', provenanceId: 'p-hp30' });
    const e = run(b);
    expect(e.regime).toBe('short');
    expect(e.overallFreshness).toBe('fresh');
    expect(e.freshness.some((f) => f.provenanceId === 'p-hp30')).toBe(false);
  });
});

describe('nowcast persistence (item 2)', () => {
  const T = '2026-12-16T00:00:00Z'; // dark at the site; the user is already there
  const atSite = prefs({ origin: { lat: 46.5, lon: -81.0 } });
  const nowcastBundle = (hp30: number, gfz: number) => {
    const b = bundle({ gfz: Array(10).fill(gfz), swpc: gfz, extraProv: [prov('p-hp30', 'nowcast', { issuedAt: before(T, 5) })],
      provOver: Object.fromEntries(['p-gfz', 'p-swpc', 'p-gem', 'p-gfs'].map((id) => [id, { issuedAt: before(T, 60) }])), over: { referenceNow: T } });
    // Realistic timing: the interval started 35 min before now and ended 5 min before (as the pipeline produces).
    b.activity.observedRecent.push({ time: before(T, 35), kp: hp30, index: 'Hp30', provenanceId: 'p-hp30' });
    return b;
  };
  it('persistence carries weight 0.5 only for slots before now + 45 min', () => {
    const e = run(nowcastBundle(9, 0), atSite, undefined, new Date(T));
    expect(e.regime).toBe('nowcast');
    expect(e.p).toBeCloseTo(0.5, 9);
    const late = e.slots.filter((s) => Date.parse(s.time) >= Date.parse(T) + 45 * MIN);
    expect(late.every((s) => s.visibility === 0 && (s.kpMax ?? 0) === 0)).toBe(true);
  });
  it('Hp30 7 with GFZ/SWPC 2 is not held all night and disagrees with the ensemble', () => {
    const e = run(nowcastBundle(7, 2), atSite, undefined, new Date(T));
    expect(e.state).not.toBe('promising');
    expect(score(e, 'activity-agreement')).toBe(0);
    expect(e.window!.minutes).toBe(30);
  });
});

describe('latest local hour across DST fall-back (item 4)', () => {
  it('2026-11-01, latestLocalHour 4 → window ends 04:00 EST = 09:00Z', () => {
    const T = '2026-11-01T00:00:00Z';
    const b = bundle({ provOver: Object.fromEntries(['p-gfz', 'p-swpc', 'p-gem', 'p-gfs'].map((id) => [id, { issuedAt: before(T, 60) }])), over: { slotStart: T, blockStart: T, issuedAt: T, referenceNow: T } });
    const e = run(b, prefs({ latestLocalHour: 4 }), undefined, new Date(T));
    expect(e.window!.end).toBe('2026-11-01T09:00:00.000Z');
  });
});

describe('range, p_eval and λ weighting (item 6)', () => {
  it('no climatology: p = 1 gives p_low = p/2 exactly (margin 0)', () => {
    const e = run(bundle());
    expect([e.p, e.pLow, e.pHigh]).toEqual([1, 0.5, 1]);
  });
  it('sampling margin: 3 of 10 GFZ members → pHigh = 0.24 + 1.96·√(p(1−p)/11)', () => {
    const e = run(bundle({ gfz: [9, 9, 9, 0, 0, 0, 0, 0, 0, 0], swpc: 0 }));
    expect(e.pHigh).toBeCloseTo(0.24 + margin(0.24), 9);
    expect(e.pLow).toBe(0);
  });
  it('λ_act and λ_sky at a 2-h lead: p = 0.9 × 0.95; range from the λ corners; p_eval slides with drive time', () => {
    const e = run(climBundle(), prefs(), climSite());
    expect(e.p).toBeCloseTo(0.9 * 0.95, 9);
    expect(e.pLow).toBeCloseTo(0.85 * 0.925 - margin(0.855), 9);
    expect(e.pHigh).toBe(1);
    const T = e.drive.minutes / 60;
    expect(e.pEval).toBeCloseTo(e.p! - Math.min(T / 6, 1) * (e.p! - e.pLow!), 12);
    const far = run(climBundle(), prefs({ origin: { lat: 45.0, lon: -81.0 } }), climSite());
    expect(far.pEval!).toBeLessThan(e.pEval! - 0.05);
    // Only climatology reaches: p = λ_act × (1 − λ_sky)
    const climOnly = run(bundle({ gfz: Array(10).fill(0), swpc: 0, climAct: Array(20).fill(9), sites: [climSite()] }), prefs(), climSite());
    expect(climOnly.p).toBeCloseTo(0.1 * 0.95, 9);
  });
  it('unassessed light pollution adds the {0, 0.67} corners to the range', () => {
    const b = (bortleEst: number | null) => { const s = site({ bortleEst }); return run(bundle({ gfz: Array(10).fill(6), swpc: 6, sites: [s] }), prefs(), s); };
    const known = b(4); // same 0.33 point term
    const unknown = b(null);
    expect([known.p, unknown.p]).toEqual([0, 0]);
    expect(known.pHigh).toBe(0);
    expect(unknown.pHigh!).toBeGreaterThan(0);
  });
});

describe('confidence factors and caps (item 6, 8)', () => {
  it('all factors 2 with climatology, ENS and two agreeing runs; uncappedState is populated', () => {
    const e = run(climBundle(), prefs(), climSite());
    expect(e.confidence.factors.map((f) => f.score)).toEqual([2, 2, 2, 2]);
    expect(e.uncappedState).toBe('exceptional');
    expect(e.state).toBe('promising');
  });
  it('freshness: one aging input → 1, two → 0', () => {
    expect(score(run(climBundle({ provOver: { 'p-gfz': { issuedAt: before(NOW, 300) } } }), prefs(), climSite()), 'freshness')).toBe(1);
    expect(score(run(climBundle({ provOver: { 'p-gfz': { issuedAt: before(NOW, 300) }, 'p-swpc': { issuedAt: before(NOW, 420) } } }), prefs(), climSite()), 'freshness')).toBe(0);
  });
  it('SWPC must agree with the GFZ median for activity agreement 2', () => {
    expect(score(run(climBundle({ swpc: 7.5 }), prefs(), climSite()), 'activity-agreement')).toBe(1);
    expect(score(run(climBundle({ gfz: [8.5, 9, 9, 9, 9, 9, 9, 9, 9, 9], swpc: 8 }), prefs(), climSite()), 'activity-agreement')).toBe(2);
  });
  it('sky agreement: disputed share, ENS presence, and fewer than 2 runs', () => {
    const disputed = withSkyExtras(site({ sky: { scenarios: [sky('gem', 'deterministic', 0, 'p-gem'), sky('gfs', 'deterministic', 50, 'p-gfs')] } }));
    expect(score(run(climBundle({ sites: [disputed] }), prefs(), disputed), 'sky-agreement')).toBe(0);
    const noEns = withSkyExtras(site(), 0, 0);
    expect(score(run(climBundle({ sites: [noEns] }), prefs(), noEns), 'sky-agreement')).toBe(1);
    const oneRun = withSkyExtras(site({ sky: { scenarios: [sky('gem', 'deterministic', 0, 'p-gem')] } }));
    expect(score(run(climBundle({ sites: [oneRun] }), prefs(), oneRun), 'sky-agreement')).toBe(1);
  });
  it('outside the model range caps confidence at Low', () => {
    const north = withSkyExtras(site({ mlat: 64 }));
    const e = run(climBundle({ sites: [north] }), prefs(), north);
    expect(e.flags).toContain('outside-model-range');
    expect(e.confidence.level).toBe('low');
  });
});

describe('states, bundle freshness and minor items (items 6, 7, 9, contract)', () => {
  it('an official ≥ G1 watch over the night gives Conditions developing; none gives Not worth the trip', () => {
    const quiet = bundle({ gfz: Array(10).fill(0), swpc: 0 });
    expect(run(quiet).state).toBe('not-worth');
    quiet.watches.push({ id: 'w', issuedAt: NOW, text: 'G1 watch', maxG: 1, validFrom: NOW, validTo: '2026-12-16T12:00:00Z', provenanceId: 'p-watch' });
    expect(run(quiet).state).toBe('developing');
  });
  it('the 3-h bundle limit applies to live bundles only, and the bundle has its own freshness entry', () => {
    const old = before(NOW, 300);
    const rec = run(bundle({ over: { mode: 'recorded', issuedAt: old } }));
    expect(rec.state).not.toBe('cant-tell');
    const entry = rec.freshness.find((f) => f.component === 'bundle')!;
    expect([entry.status, /Recorded bundle/.test(entry.text)]).toEqual(['fresh', true]);
    const live = run(bundle({ over: { mode: 'live', issuedAt: before(NOW, 60) } }));
    expect(live.freshness.find((f) => f.component === 'bundle')!.status).toBe('aging');
  });
  it('no dark slot in the data after arrival → Can\'t tell, not a zero', () => {
    const e = run(bundle({ over: { slots: 40 } }), prefs({ earliestDeparture: '2026-12-16T12:00:00Z' }));
    expect(e.state).toBe('cant-tell');
    expect(e.flags).toEqual(['no-dark-in-data']);
  });
  it('§15.11 engine: no climatology and a window more than 24 h ahead → Possible at most', () => {
    const e = run(bundle(), prefs({ earliestDeparture: '2026-12-16T21:00:00Z' })); // next night, ~26 h lead
    expect(e.leadMinutes!).toBeGreaterThan(24 * 60);
    expect(e.state).toBe('possible');
    expect(e.caps).toContain('Too far ahead to rate higher without a historical baseline');
  });
  it('dropped scenarios are named in the risks', () => {
    const b = bundle();
    b.activity.scenarios.push(act('mystery', 'forecast', 'unknown-model', 9, 'p-gfz'));
    expect(run(b).risks.some((r) => /not part of method m1: mystery/.test(r.text))).toBe(true);
  });
  it('evaluate() reports a live stale bundle as stale with no numbers', () => {
    const r = evaluate(bundle({ over: { mode: 'live', issuedAt: before(NOW, 200) } }), prefs(), new Date(NOW));
    expect(r.appState).toBe('stale');
    expect(r.ranked[0]!.p).toBeNull();
  });
});

describe('nowcast persistence timing (final review W3)', () => {
  const T = '2026-12-16T00:01:26Z'; // like the recorded bundle: not on a :00/:30 boundary
  const atSite = prefs({ origin: { lat: 46.5, lon: -81.0 } });
  const withLastHp30 = (startMinBefore: number) => {
    const b = bundle({ gfz: Array(10).fill(0), swpc: 0, extraProv: [prov('p-hp30', 'nowcast', { issuedAt: before(T, 1) })],
      provOver: Object.fromEntries(['p-gfz', 'p-swpc', 'p-gem', 'p-gfs'].map((id) => [id, { issuedAt: before(T, 60) }])), over: { referenceNow: T } });
    b.activity.observedRecent.push({ time: before(T, startMinBefore), kp: 9, index: 'Hp30', provenanceId: 'p-hp30' });
    return run(b, atSite, undefined, new Date(T));
  };
  it('an Hp30 interval that ended ~1 min ago (started 31.4 min ago) is used for persistence', () => {
    expect(withLastHp30(31.4).p).toBeGreaterThan(0);
  });
  it('an interval that has not ended yet is never used (its value cannot exist yet)', () => {
    expect(withLastHp30(10).p).toBe(0);
  });
  it('an interval that ended more than 30 min ago is too old', () => {
    expect(withLastHp30(70).p).toBe(0);
  });
});

describe('model disagreement (Phase 3 step 6): confidence and "What could go wrong" only', () => {
  const texts = (e: SiteEvaluation) => e.risks.map((r) => r.text);
  const skyText = (e: SiteEvaluation) => e.confidence.factors.find((f) => f.name === 'sky-agreement')!.text;
  const ENS_RISK = /ensemble is (cloudier|clearer) than the main models/;
  const ACT_RISK = /SWPC and GFZ activity forecasts differ|GFZ activity runs spread/;
  // GEM and GFS with constant cloud `det`; 10 ENS members, the first `clearN` clear (0%), the rest overcast.
  const ensSite = (clearN: number, det = 0, model?: string, detIds = ['gem', 'gfs']) => withSkyExtras(site({ sky: { scenarios: [
    ...detIds.map((id) => sky(id, 'deterministic', det, `p-${id}`)),
    ...Array.from({ length: 10 }, (_, i) => ({ ...sky(`ens-${i}`, 'ensemble', i < clearN ? 0 : 100, 'p-ens'), ...(model ? { model } : {}) })),
  ] } }), 0, 0);
  const runSite = (s: Site, o: Parameters<typeof bundle>[0] = {}) => run(climBundle({ sites: [s], ...o }), prefs(), s);

  it('ensemble cloudier than the deterministic runs: sky agreement 2 → 1 and a negative risk naming both shares', () => {
    const e = runSite(ensSite(2, 0, 'ecmwf_ifs025_ensemble'));
    expect(score(e, 'sky-agreement')).toBe(1);
    expect(skyText(e)).toBe('The cloud ensemble and the main cloud models disagree');
    const r = e.risks.find((x) => ENS_RISK.test(x.text))!;
    expect(r).toEqual({ text: 'The ECMWF ensemble is cloudier than the main models here: 20% vs 100% of dark half-hours clear', tone: 'negative', provenanceIds: ['p-gem', 'p-gfs', 'p-ens'] });
    // One deterministic run (sky agreement 1) drops to 0.
    expect(score(runSite(ensSite(2, 0, undefined, ['gem'])), 'sky-agreement')).toBe(0);
  });
  it('ensemble clearer than the deterministic runs: same drop, says "clearer"; unknown models are not called ECMWF', () => {
    const e = runSite(ensSite(10, 100));
    expect(score(e, 'sky-agreement')).toBe(1);
    expect(texts(e)).toContain('The cloud ensemble is clearer than the main models here: 100% vs 0% of dark half-hours clear');
  });
  it('shares within the threshold (gap 0.3, and exactly 0.4): no item, sky agreement stays 2', () => {
    for (const clearN of [7, 6]) {
      const e = runSite(ensSite(clearN));
      expect(score(e, 'sky-agreement'), `clearN ${clearN}`).toBe(2);
      expect(texts(e).filter((t) => ENS_RISK.test(t)), `clearN ${clearN}`).toEqual([]);
    }
  });
  it('ensemble slots with no value are left out, not counted as cloudy', () => {
    const gappy = (s: Site) => { for (const sc of s.sky.scenarios) if (sc.kind === 'ensemble') sc.total = sc.total.map((t, i) => (i % 2 ? null : t)); return s; };
    const e = runSite(gappy(ensSite(10)));
    expect(score(e, 'sky-agreement')).toBe(2);
    expect(texts(e).filter((t) => ENS_RISK.test(t))).toEqual([]);
  });
  it('like for like: thin high cloud (layered runs clear, same total as the ensemble) is not a disagreement', () => {
    // GEM/GFS: total 60 all high (ceff 30, clear for p); 10 ensemble members total 60 (cloudy). Same total cloud.
    const layered = (id: string) => ({ ...sky(id, 'deterministic', 60, `p-${id}`), low: Array(72).fill(0), mid: Array(72).fill(0), high: Array(72).fill(60) });
    const s = withSkyExtras(site({ sky: { scenarios: [layered('gem'), layered('gfs'), ...Array.from({ length: 10 }, (_, i) => sky(`ens-${i}`, 'ensemble', 60, 'p-ens'))] } }), 0, 0);
    const e = runSite(s);
    expect(texts(e).filter((t) => ENS_RISK.test(t))).toEqual([]);
    expect(score(e, 'sky-agreement')).toBe(2);
  });
  it('ensemble missing: cannot judge, so no item and the sky factor is unchanged', () => {
    const e = runSite(withSkyExtras(site(), 0, 0));
    expect(score(e, 'sky-agreement')).toBe(1);
    expect(skyText(e)).toBe('Cloud models mostly agree, but the ensemble is missing');
    expect(texts(e).filter((t) => ENS_RISK.test(t))).toEqual([]);
  });
  it('SWPC and the GFZ median differ by more than 1 Kp: a negative risk; exactly 1 Kp is not one', () => {
    const e = run(climBundle({ swpc: 7.5 }), prefs(), climSite());
    expect(e.risks.find((r) => /SWPC and GFZ/.test(r.text))).toEqual({ text: 'SWPC and GFZ activity forecasts differ by about 1.5 Kp in the window', tone: 'negative', provenanceIds: ['p-gfz', 'p-swpc'] });
    expect(texts(run(climBundle({ gfz: [8.5, 9, 9, 9, 9, 9, 9, 9, 9, 9], swpc: 8 }), prefs(), climSite())).filter((t) => ACT_RISK.test(t))).toEqual([]);
  });
  it('GFZ members spread over more than 2 Kp: a negative risk; a spread of exactly 2 is not one', () => {
    const wide = run(climBundle({ gfz: [6, 9, 9, 9, 9, 9, 9, 9, 9, 9] }), prefs(), climSite());
    expect(score(wide, 'activity-agreement')).toBe(0);
    expect(texts(wide)).toContain('The GFZ activity runs spread over 3.0 Kp in the window, so activity is uncertain');
    expect(texts(run(climBundle({ gfz: [7, 9, 9, 9, 9, 9, 9, 9, 9, 9] }), prefs(), climSite())).filter((t) => ACT_RISK.test(t))).toEqual([]);
  });
  it('component shares for §12.2 verification: sky clear share follows the cloud, activity share the Kp', () => {
    const clear = runSite(ensSite(10, 0)); // every deterministic run and ensemble member clear
    const overcast = runSite(ensSite(0, 100)); // nothing clear
    expect(clear.components!.skyClearShare).toBeCloseTo(1, 9);
    expect(overcast.components!.skyClearShare).toBe(0);
    const strong = run(climBundle({ gfz: Array(10).fill(9), swpc: 9 }), prefs(), climSite());
    const quiet = run(climBundle({ gfz: Array(10).fill(0), swpc: 0 }), prefs(), climSite());
    expect(strong.components!.activityReachShare).toBeCloseTo(1, 9);
    expect(quiet.components!.activityReachShare).toBe(0);
  });
  it('the engine uses the site’s magnetic-local-time offset (§4.1): kpReq per slot follows it', () => {
    const base = climSite();
    const kpReqs = (mltOffsetH: number | null) => run(climBundle(), prefs(), { ...base, mltOffsetH }).slots.map((x) => x.kpReq);
    const none = kpReqs(null);
    const shifted = kpReqs(3); // 3 h later in MLT moves evening slots into the 21–03 core band (lower penalty)
    expect(none.some((k) => k != null)).toBe(true);
    expect(shifted).not.toEqual(none);
    // Never higher anywhere it moved toward midnight in the evening: the first dark slots get easier.
    const firstDark = none.findIndex((k) => k != null);
    expect(shifted[firstDark]!).toBeLessThan(none[firstDark]!);
  });
  it('observed or reconstructed (hindsight) activity: no activity disagreement items', () => {
    const recon = run(climBundle({ gfz: [6, 9, 9, 9, 9, 9, 9, 9, 9, 9], swpc: 6, provOver: { 'p-gfz': { origin: 'reconstructed' } } }), prefs(), climSite());
    expect(recon.flags).toContain('reconstructed-activity');
    expect(texts(recon).filter((t) => ACT_RISK.test(t))).toEqual([]);
    // Smoke check only: observed activity is used only when no forecast exists (§15.7), so there are no GFZ/SWPC
    // values to compare here anyway. The reconstructed case above is the one that exercises the suppression.
    const b = climBundle({ gfz: [], swpc: null, extraProv: [prov('p-obs', 'activity', { origin: 'observed' })] });
    b.activity.scenarios.push(act('observed', 'observed', 'gfz-definitive', 9, 'p-obs'));
    expect(texts(run(b, prefs(), climSite())).filter((t) => ACT_RISK.test(t))).toEqual([]);
  });
});
