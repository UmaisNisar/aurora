// Scenario tests: the real m0 engine on the real recorded and replay bundles in data/bundles.
// They pin trust invariants (methodology §10.1, §10.2, §15) rather than exact numbers, so a data
// refresh does not break them but a rule change does.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LONG_DRIVE_RISK, OBSERVED_ACTIVITY_RISK, REC_STATE_ORDER, accessTier, evaluate,
  type Bundle, type EvaluationResult, type RecState, type SiteEvaluation, type TimeWindow, type TripPrefs,
} from '../packages/core/src/index.ts';

const DIR = join(import.meta.dirname, '../data/bundles');
// data/bundles is generated from data/raw and git-ignored. `npm test` builds it first (pretest).
if (!existsSync(join(DIR, 'index.json'))) {
  throw new Error('data/bundles is missing: run `npm run bundles` (or use `npm test`, which builds it first).');
}
const MIN = 60_000;
const ORIGIN = { lat: 43.6532, lon: -79.3832 }; // Toronto city hall
const prefs = (o: Partial<TripPrefs> = {}): TripPrefs => ({
  origin: ORIGIN, originLabel: 'Toronto', maxDriveMin: 360, minState: 'promising', minPct: null, minWindowMin: 45,
  earliestDeparture: null, latestLocalHour: null, timeZone: 'America/Toronto', ...o,
});
const rank = (s: RecState) => REC_STATE_ORDER.indexOf(s);

const index = JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8')) as { file: string; mode: string }[];
const bundles = new Map<string, Bundle>();
const bundle = (id: string): Bundle => {
  let b = bundles.get(id);
  if (!b) bundles.set(id, (b = JSON.parse(readFileSync(join(DIR, `${id}.json`), 'utf8')) as Bundle));
  return b;
};
const results = new Map<string, EvaluationResult>();
/** evaluate() at the bundle's referenceNow (as the app does for recorded and replay data). */
const result = (id: string, p?: TripPrefs): EvaluationResult => {
  const run = () => evaluate(bundle(id), p ?? prefs(), new Date(bundle(id).referenceNow));
  if (p) return run();
  let r = results.get(id);
  if (!r) results.set(id, (r = run()));
  return r;
};
const ids = index.map((e) => e.file.replace(/\.json$/, ''));
const replays = index.filter((e) => e.mode === 'replay').map((e) => e.file.replace(/\.json$/, ''));
const tierOf = (id: string, siteId: string) => accessTier(bundle(id).sites.find((s) => s.id === siteId)!.access.status);
const DISPUTED = /^Cloud models disagree by more than \d+ points in (\d+) half-hour\(s\) after arrival$/;

it('covers the recorded bundle and the three replays', () => {
  expect(ids.sort()).toEqual(['recorded-20261130T0300Z', 'replay-2024-05-10', 'replay-2024-09-11', 'replay-2025-11-11']);
});

describe.each(ids)('every bundle: %s', (id) => {
  const ranked = () => result(id).ranked;

  it('evaluates the in-range sites, each marked experimental', () => {
    expect(ranked().length).toBeGreaterThanOrEqual(25);
    for (const e of ranked()) expect(`${e.siteId}:${e.methodStatus}`).toBe(`${e.siteId}:experimental`);
  });

  it('p, pLow, pHigh are all null (cant-tell) or ordered within [0, 1]', () => {
    for (const e of ranked()) {
      if (e.p === null || e.pLow === null || e.pHigh === null) {
        expect([e.siteId, e.state, e.p, e.pLow, e.pHigh]).toEqual([e.siteId, 'cant-tell', null, null, null]);
        continue;
      }
      expect([e.siteId, 0 <= e.pLow, e.pLow <= e.p, e.p <= e.pHigh, e.pHigh <= 1]).toEqual([e.siteId, true, true, true, true]);
    }
  });

  it('no site over 2 h of drive is Promising or above without at least Moderate confidence', () => {
    const bad = ranked().filter((e) => e.drive.minutes > 120 && rank(e.state) >= rank('promising') && e.confidence.level === 'low');
    expect(bad.map((e) => e.siteId)).toEqual([]);
  });

  it('Strong and Exceptional are never shown (disabled in m0)', () => {
    expect(ranked().filter((e) => e.state === 'strong' || e.state === 'exceptional').map((e) => e.siteId)).toEqual([]);
  });

  it('best is never closed at night, and is the first eligible row of the ranked list', () => {
    const { best } = result(id);
    const firstEligible = ranked().find((e) => tierOf(id, e.siteId) < 3 && e.state !== 'cant-tell') ?? null;
    expect(best?.siteId ?? null).toBe(firstEligible?.siteId ?? null);
    if (best) expect(bundle(id).sites.find((s) => s.id === best.siteId)!.access.status).not.toBe('posted-hours-closed-at-night');
  });

  it('windows sit on the 30-min grid, last ≥ 30 min, start ≥ arrival + 15 min; leave-by is before the window', () => {
    const onGrid = (w: TimeWindow, e: SiteEvaluation) => {
      const s = Date.parse(w.start);
      expect([e.siteId, s % (30 * MIN), w.minutes >= 30, w.minutes % 30, Date.parse(w.end) - s]).toEqual([e.siteId, 0, true, 0, w.minutes * MIN]);
      expect(s, `${e.siteId} window before arrival + 15 min`).toBeGreaterThanOrEqual(Date.parse(e.arrival) + 15 * MIN);
    };
    for (const e of ranked()) {
      expect(e.leaveBy === null, `${e.siteId} leaveBy without a window`).toBe(e.window === null);
      if (e.window) {
        onGrid(e.window, e);
        expect(Date.parse(e.leaveBy!), `${e.siteId} leave by after the window starts`).toBeLessThanOrEqual(Date.parse(e.window.start));
        expect(Date.parse(e.leaveBy!)).toBeGreaterThanOrEqual(Date.parse(e.departure));
      }
      if (e.secondChance) onGrid(e.secondChance, e);
    }
  });

  it('privacy: the result never contains the origin coordinates', () => {
    const json = JSON.stringify(result(id));
    expect(json).not.toContain(String(ORIGIN.lat));
    expect(json).not.toContain(String(Math.abs(ORIGIN.lon)));
  });
});

describe.each(replays)('replay honesty: %s', (id) => {
  const ranked = () => result(id).ranked;

  it('every site is flagged as reconstructed activity and says so in its risks', () => {
    for (const e of ranked()) {
      expect(e.flags, e.siteId).toContain('reconstructed-activity');
      expect(e.risks.map((r) => r.text), e.siteId).toContain(OBSERVED_ACTIVITY_RISK);
    }
  });

  it('confidence is never above Low', () => {
    expect(ranked().filter((e) => e.confidence.level !== 'low').map((e) => `${e.siteId}:${e.confidence.level}`)).toEqual([]);
  });

  it('no reason presents hindsight as a forecast', () => {
    const why = ranked().flatMap((e) => e.why.map((w) => w.text));
    expect(why.filter((t) => /activity forecast runs/i.test(t))).toEqual([]);
    const hindsight = why.filter((t) => /era5|observed/i.test(t));
    expect(hindsight.length).toBeGreaterThan(0); // otherwise the next line checks nothing
    expect(hindsight.filter((t) => !t.startsWith('What actually happened'))).toEqual([]);
  });
});

describe('scenarios', () => {
  it('May 2024 (G5, mostly clear): an opportunity within 2 h of Toronto', () => {
    const r = result('replay-2024-05-10');
    expect(r.appState).toBe('opportunity');
    expect(r.best?.state).toBe('promising');
    expect(r.best!.drive.minutes).toBeLessThanOrEqual(120);
    expect(r.ranked.some((e) => e.state === 'promising')).toBe(true);
  });

  it('Nov 2025 (strong storm, overcast): nothing above Conditions developing', () => {
    const r = result('replay-2025-11-11');
    expect(r.ranked.filter((e) => rank(e.state) > rank('developing')).map((e) => e.siteId)).toEqual([]);
    expect(r.appState).not.toBe('opportunity');
    expect(r.appState).not.toBe('developing');
  });

  it('recorded quiet night: app Quiet, nothing above Not worth the trip', () => {
    const r = result('recorded-20261130T0300Z');
    expect(r.appState).toBe('quiet');
    expect(r.ranked.filter((e) => rank(e.state) > rank('not-worth')).map((e) => e.siteId)).toEqual([]);
  });

  it('Sep 2024 (models disagree): the disagreement risk counts exactly the disputed dark half-hours after arrival; no Promising', () => {
    const r = result('replay-2024-09-11');
    let sitesWithDispute = 0;
    for (const e of r.ranked) {
      // §10.1 search space: from arrival + 15 min through the end of the first dark run.
      let i = e.slots.findIndex((s) => s.afterArrival);
      while (i >= 0 && i < e.slots.length && e.slots[i]!.dark === 'not-dark') i++;
      let disputed = 0;
      for (; i >= 0 && i < e.slots.length && e.slots[i]!.dark !== 'not-dark'; i++) if (e.slots[i]!.disputed) disputed++;
      const risk = e.risks.map((x) => DISPUTED.exec(x.text)).find((m) => m !== null);
      expect([e.siteId, risk ? Number(risk[1]) : 0]).toEqual([e.siteId, disputed]);
      if (disputed > 0) sitesWithDispute++;
    }
    expect(sitesWithDispute).toBeGreaterThanOrEqual(10);
    expect(r.ranked.filter((e) => rank(e.state) >= rank('promising')).map((e) => e.siteId)).toEqual([]);
  });

  it('long drives (max 8 h, May 2024): far sites are Possible at most and carry the long-drive reason', () => {
    const b = bundle('replay-2024-05-10');
    const r = result('replay-2024-05-10', prefs({ maxDriveMin: 480 }));
    const name = (e: SiteEvaluation) => b.sites.find((s) => s.id === e.siteId)!.name;
    const far = r.ranked.filter((e) => e.drive.minutes > 240);
    expect(far.map(name).join('|')).toMatch(/Killarney/);
    expect(far.map(name).join('|')).toMatch(/Temagami/);
    expect(far.map(name).join('|')).toMatch(/Manitoulin/);
    for (const e of r.ranked.filter((x) => x.drive.minutes > 120)) {
      expect(rank(e.state), `${name(e)} is ${e.state}`).toBeLessThanOrEqual(rank('possible'));
      expect(e.risks.map((x) => x.text), name(e)).toContain(LONG_DRIVE_RISK);
    }
    // Sites the policy rows alone would make Promising are capped, and the cap says why.
    const capped = r.ranked.filter((e) => e.drive.minutes > 120 && rank(e.uncappedState ?? 'cant-tell') >= rank('promising'));
    expect(capped.length).toBeGreaterThan(0);
    for (const e of capped) expect(e.caps.some((c) => c.startsWith('Long drive:')), name(e)).toBe(true);
    // Short drives never carry the long-drive line.
    expect(r.ranked.filter((e) => e.drive.minutes <= 120 && e.risks.some((x) => x.text === LONG_DRIVE_RISK)).map(name)).toEqual([]);
  });
});
