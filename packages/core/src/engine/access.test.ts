// Access-aware ranking, upside uncertainty (§15.13), explanation dedupe, and the app-level monitoring rule.
import { describe, expect, it } from 'vitest';
import { evaluate, evaluateSite, straightLineDrive, ACCESS_UNCONFIRMED, CLOSED_AT_NIGHT, PERMIT_REQUIRED } from '../index.ts';
import type { AccessStatus, Bundle, Site } from '../types/index.ts';
import { NOW, bundle, prefs, site } from './testBundle.ts';

const now = new Date(NOW);
const withAccess = (id: string, status: AccessStatus, over: Partial<Site> = {}) =>
  site({ id, name: `Site ${id}`, ...over, access: { ...site().access, status, note: `Note for ${id}.` } });
const UNREACHABLE = { mlat: 41 }; // equatorward of table(9) + δ → Not worth the trip

describe('access-aware ranking', () => {
  it('within one state, ranks by access tier; p and state are not changed by access', () => {
    const sites = [withAccess('closed', 'posted-hours-closed-at-night'), withAccess('permit', 'permit-required'), withAccess('unk', 'unknown'), withAccess('ok', 'verified-night-access')];
    const r = evaluate(bundle({ sites }), prefs(), now);
    expect(r.ranked.map((e) => e.siteId)).toEqual(['ok', 'unk', 'permit', 'closed']);
    expect(new Set(r.ranked.map((e) => `${e.state} ${e.p}`)).size).toBe(1);
    expect(r.best?.siteId).toBe('ok');
    const closed = r.ranked.find((e) => e.siteId === 'closed')!;
    expect(closed.caps).toContain(CLOSED_AT_NIGHT);
    expect(closed.stateReasons).toContain(CLOSED_AT_NIGHT);
    expect(r.ranked.find((e) => e.siteId === 'permit')!.stateReasons).toContain(PERMIT_REQUIRED);
  });
  it('ranks by state before access tier (closed-at-night always last), so the list agrees with best', () => {
    const sites = [
      withAccess('verified-low', 'verified-night-access', UNREACHABLE),
      withAccess('open-high', 'unknown'),
      withAccess('closed-high', 'posted-hours-closed-at-night'),
    ];
    const r = evaluate(bundle({ sites }), prefs(), now);
    const state = (id: string) => r.ranked.find((e) => e.siteId === id)!.state;
    expect(state('open-high')).toBe('promising');
    expect(state('verified-low')).toBe('not-worth');
    expect(r.ranked.map((e) => e.siteId)).toEqual(['open-high', 'verified-low', 'closed-high']);
    expect(r.best?.siteId).toBe(r.ranked[0]!.siteId);
  });
  it('a closed-at-night site is never best and never drives the opportunity state or headline', () => {
    const r = evaluate(bundle({ sites: [withAccess('closed', 'posted-hours-closed-at-night'), withAccess('open', 'unknown', UNREACHABLE)] }), prefs(), now);
    expect(r.ranked.find((e) => e.siteId === 'closed')!.state).toBe('promising');
    expect(r.best?.siteId).toBe('open');
    expect(r.appState).not.toBe('opportunity');
    expect(r.headline).not.toMatch(/Site closed/);
  });
  it('when every site in range is closed at night, there is no best and no opportunity', () => {
    const r = evaluate(bundle({ sites: [withAccess('c1', 'posted-hours-closed-at-night'), withAccess('c2', 'posted-hours-closed-at-night')] }), prefs(), now);
    expect(r.ranked.every((e) => e.state === 'promising')).toBe(true);
    expect(r.best).toBeNull();
    expect(r.appState).toBe('quiet');
  });
  it('a permit-required site is best only when no tier 0–1 site has a state ≥ its own', () => {
    const alone = evaluate(bundle({ sites: [withAccess('permit', 'permit-required'), withAccess('open', 'unknown', UNREACHABLE)] }), prefs(), now);
    expect(alone.best?.siteId).toBe('permit');
    const tie = evaluate(bundle({ sites: [withAccess('permit', 'permit-required'), withAccess('open', 'unknown')] }), prefs(), now);
    expect(tie.best?.siteId).toBe('open');
  });
  it('unconfirmed access adds a negative risk; check-park-rules includes the site note', () => {
    const s = withAccess('park', 'check-park-rules');
    const e = evaluateSite(bundle({ sites: [s] }), s, straightLineDrive(prefs().origin, s), prefs(), now);
    const risk = e.risks.find((x) => x.text.startsWith(ACCESS_UNCONFIRMED))!;
    expect(risk.tone).toBe('negative');
    expect(risk.text).toContain('Note for park.');
  });
});

describe('upside uncertainty (§15.13)', () => {
  it('Not worth the trip with pHigh ≥ 0.25 and high EVM ≥ 10 min becomes Conditions developing', () => {
    const s = site({ bortleEst: 4 }); // point kpReq ≥ 6.57; the δ = 0 corner reaches at Kp 6.2
    const e = evaluateSite(bundle({ gfz: Array(10).fill(6.2), swpc: 6.2, sites: [s] }), s, straightLineDrive(prefs().origin, s), prefs(), now);
    expect(e.p).toBe(0);
    expect(e.pHigh!).toBeGreaterThanOrEqual(0.25);
    expect(e.state).toBe('developing');
    expect(e.stateReasons[0]).toBe('Could be much better than the central estimate — the estimate depends on unverified assumptions');
    const flat = evaluateSite(bundle({ gfz: Array(10).fill(0), swpc: 0, sites: [s] }), s, straightLineDrive(prefs().origin, s), prefs(), now);
    expect(flat.state).toBe('not-worth');
  });
});

describe('explanations are deduplicated', () => {
  it('identical texts merge into one item with both provenance ids', () => {
    const b: Bundle = bundle({ provOver: { 'p-gem': { origin: 'reconstructed', product: 'previous runs' }, 'p-gfs': { origin: 'reconstructed', product: 'previous runs' } } });
    const e = evaluateSite(b, b.sites[0]!, straightLineDrive(prefs().origin, b.sites[0]!), prefs(), now);
    const same = e.risks.filter((r) => /previous runs is reconstructed/.test(r.text));
    expect(same).toHaveLength(1);
    expect(same[0]!.provenanceIds).toEqual(['p-gem', 'p-gfs']);
    expect(new Set(e.risks.map((r) => r.text)).size).toBe(e.risks.length);
  });
});

describe('monitoring follows the per-site §10.2 rule', () => {
  const quiet = () => bundle({ gfz: Array(10).fill(0), swpc: 0 });
  it('an alert with no stated validity does not make the app "monitoring"', () => {
    const b = quiet();
    b.watches.push({ id: 'ALTK05', issuedAt: '2026-12-14T15:00:00Z', text: 'ALERT: Geomagnetic K-index of 5', maxG: 1, validFrom: null, validTo: null, provenanceId: 'p-w' });
    expect(evaluate(b, prefs(), now).appState).toBe('quiet');
  });
  it('a ≥ G1 watch whose validity covers the night does', () => {
    const b = quiet();
    b.watches.push({ id: 'WATA', issuedAt: NOW, text: 'WATCH: G1', maxG: 1, validFrom: NOW, validTo: '2026-12-16T12:00:00Z', provenanceId: 'p-w' });
    expect(evaluate(b, prefs(), now).appState).toBe('monitoring');
  });
});

describe('hindsight is labelled as hindsight in explanations', () => {
  it('observed activity and observed cloud never read as forecasts in "Why this destination?"', async () => {
    const { act, sky, prov } = await import('./testBundle.ts');
    const s = site({ sky: { scenarios: [sky('gem', 'deterministic', 0, 'p-gem'), sky('gfs', 'deterministic', 0, 'p-gfs'), sky('observed-era5', 'observed', 0, 'p-era5')] } });
    const b = bundle({ gfz: [], swpc: null, sites: [s], extraProv: [prov('p-obs', 'activity', { origin: 'observed' }), prov('p-era5', 'sky', { origin: 'observed' })] });
    b.activity.scenarios.push(act('observed', 'observed', 'gfz-definitive', 9, 'p-obs'));
    const e = evaluate(b, prefs(), now).ranked[0]!;
    const texts = e.why.map((w) => w.text);
    expect(texts.some((t) => /activity forecast runs/.test(t))).toBe(false);
    expect(texts.some((t) => /^What actually happened \(hindsight, not a forecast\): activity reached/.test(t))).toBe(true);
    const era5 = e.why.find((w) => w.provenanceIds.includes('p-era5'))!;
    expect(era5.text).toMatch(/^What actually happened \(observed-era5, hindsight, not used in the estimate\)/);
    expect(era5.tone).toBe('neutral');
    expect(texts.some((t) => /^Cloud model observed-era5/.test(t))).toBe(false);
  });
});

describe('unreadable timestamps', () => {
  it('a forecast whose issue time cannot be parsed is stale, never fresh (→ Can\'t tell when required)', () => {
    const b = bundle({ provOver: { 'p-gfz': { issuedAt: 'garbage', retrievedAt: 'garbage' }, 'p-swpc': { issuedAt: 'garbage', retrievedAt: 'garbage' } } });
    const e = evaluate(b, prefs(), now).ranked[0]!;
    const f = e.freshness.filter((x) => x.provenanceId === 'p-gfz' || x.provenanceId === 'p-swpc');
    expect(f.length).toBeGreaterThan(0);
    expect(f.every((x) => x.status === 'stale')).toBe(true);
    expect(e.state).toBe('cant-tell');
    expect(e.p).toBeNull();
  });
});

describe('routed drive times (evaluate opts.drive)', () => {
  const routed = (minutes: number) => ({ minutes, method: 'routing' as const, label: `${minutes} min (openrouteservice)`, distanceKm: 0 });

  it('uses the routed estimate when given, and straight-line when the router has no answer', () => {
    const b = bundle();
    const [first, second] = b.sites;
    const r = evaluate(b, prefs(), now, { drive: (s) => (s.id === first!.id ? routed(7) : null) });
    const all = [...r.ranked.map((e) => [e.siteId, e.drive] as const), ...r.outOfRange.map((o) => [o.siteId, o.drive] as const)];
    expect(all.find(([id]) => id === first!.id)?.[1]).toMatchObject({ method: 'routing', minutes: 7 });
    if (second) expect(all.find(([id]) => id === second.id)?.[1]).toEqual(straightLineDrive(prefs().origin, second));
  });

  it('a routed time beyond the maximum drive moves the site out of range; invalid minutes fall back', () => {
    const b = bundle();
    const id = b.sites[0]!.id;
    const far = evaluate(b, prefs(), now, { drive: () => routed(prefs().maxDriveMin + 1) });
    expect(far.outOfRange.some((o) => o.siteId === id && o.drive.method === 'routing')).toBe(true);
    const bad = evaluate(b, prefs(), now, { drive: () => routed(Number.NaN) });
    expect([...bad.ranked.map((e) => e.drive), ...bad.outOfRange.map((o) => o.drive)].every((d) => d.method === 'straight-line')).toBe(true);
  });
});
