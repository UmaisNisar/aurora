// Failure injection across packages: the committed recorded capture as the server's live snapshots, one
// provider key broken at a time (absent; failed with the old copy kept; malformed; aged past the soft and
// the hard freshness limit), then buildLive → evaluate, as the phone does. The rule under test: missing,
// broken or stale inputs give "Can't tell", a documented cap or lower confidence, never a number that
// rests on them (methodology §5.2, §9, §10.2, §11.2, §15.3, §15.8, §15.11).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLive, sectionIdsFor, decodeSnapshot, encodeSnapshot, isoZ, pointsFor, sectionRequests, toRawSnapshot, toSnapshotEntry, type SectionId, type Snapshot, type SnapshotEntry } from '../packages/bundle/src/index.ts';
import { M0, REC_STATE_ORDER, evaluate, type Bundle, type EvaluationResult, type RecState, type SiteEvaluation, type TripPrefs } from '../packages/core/src/index.ts';
import { compactKpHistory } from './build-bundle.ts';
import { RAW, loadCatalog, loadKpHistory } from './lib/inputs.ts';
import { RawStore } from './lib/raw-store.ts';

const dir = readdirSync(RAW).filter((d) => d.startsWith('recorded-')).sort().at(-1)!;
const store = new RawStore(join(RAW, dir));
const REF = store.entries.map((e) => e.retrievedAt).sort().at(-1)!;
const REF_MS = Date.parse(REF);
const H = 3_600_000;
const catalog = loadCatalog();
const kpFile = compactKpHistory(loadKpHistory());
const points = pointsFor(catalog.sites);
const SECTIONS = sectionIdsFor(catalog.sites.length);
const NO_CLIM: SectionId[] = ['space', 'sky', 'ens'];
const SECTION_OF = new Map(SECTIONS.flatMap((s) => sectionRequests(s, REF, points).map((r) => [r.key, s] as const)));
const prefs = (o: Partial<TripPrefs> = {}): TripPrefs => ({
  origin: { lat: 43.6532, lon: -79.3832 }, originLabel: 'Toronto', maxDriveMin: 360, minState: 'promising', minPct: null, minWindowMin: 45,
  earliestDeparture: null, latestLocalHour: null, timeZone: 'America/Toronto', ...o,
});
const rank = (s: RecState | undefined) => (s === undefined ? -1 : REC_STATE_ORDER.indexOf(s));

// ─── The baseline: every input fresh at REF, a storm and a mostly clear sky, so caps and "Can't tell" show ───────────
const plus = (d: number) => (n: number) => Math.round(Math.min(9, n + d) * 100) / 100;
const plus4 = plus(4);
const plus5 = plus(5); // SWPC a little stronger, so SWPC alone would rate a site above the GFZ-missing cap
const STORM: Record<string, (body: string) => string> = {
  'gfz-kp-ensemble': (b) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(b) as Record<string, Record<string, unknown>>).map(([col, v]) =>
    [col, /^(kp_\d+|minimum|median|maximum|0\.\d+-quantile)$/.test(col) ? Object.fromEntries(Object.entries(v).map(([i, x]) => [i, typeof x === 'number' ? plus4(x) : x])) : v]))),
  'swpc-kp-forecast': (b) => JSON.stringify((JSON.parse(b) as { kp: number; observed: string }[]).map((r) => (r.observed === 'predicted' ? { ...r, kp: plus5(r.kp) } : r))),
  'swpc-3day': (b) => b.replace(/^(\d{2}-\d{2}UT\s+)([\d.]+)(\s+)([\d.]+)(\s+)([\d.]+)/gm, (_m, h: string, a: string, s1: string, c: string, s2: string, d: string) =>
    `${h}${plus5(+a).toFixed(2)}${s1}${plus5(+c).toFixed(2)}${s2}${plus5(+d).toFixed(2)}`),
  'om-forecast': (b) => clearSky(b),
  'om-ensemble': (b) => clearSky(b),
};
/** A mostly clear night: every forecast cloud value cut to a fifth (ERA5 history is left alone). */
function clearSky(body: string): string {
  const locs = JSON.parse(body) as { hourly: Record<string, (number | null)[]> }[];
  for (const l of locs) for (const [k, v] of Object.entries(l.hourly)) if (k.startsWith('cloud_cover')) l.hourly[k] = v.map((x) => (x === null ? null : Math.round(x / 5)));
  return JSON.stringify(locs);
}
/** Run start for the cloud metas: the capture's runs were already 9–15 h old (past the 9-h soft limit). */
const setInit = (b: string, ms: number) => b.replace(/"last_run_initialisation_time":\d+/, `"last_run_initialisation_time":${Math.floor(ms / H) * 3600}`);

function baseEntries(storm: boolean): Map<string, SnapshotEntry> {
  const out = new Map<string, SnapshotEntry>();
  for (const key of SECTION_OF.keys()) {
    const e = toSnapshotEntry(key, store.load(key)!);
    if (key.startsWith('om-meta-')) e.body = setInit(e.body, REF_MS - 3 * H);
    if (storm && STORM[key]) e.body = STORM[key](e.body);
    out.set(key, e);
  }
  return out;
}

/**
 * The entry as an older fetch would have left it: retrievedAt `hours` before REF, and the issue time the
 * entry itself carries moved with it (GFZ Last-Modified, the SWPC text's ":Issued:", an Open-Meteo run start).
 * The ECMWF ensemble carries its meta along: the worker keeps the two paired (scheduled.ts).
 */
function aged(es: Map<string, SnapshotEntry>, key: string, hours: number): void {
  const at = REF_MS - hours * H;
  const e = { ...es.get(key)!, retrievedAt: isoZ(at), headers: { ...es.get(key)!.headers } };
  if (e.headers['last-modified']) e.headers['last-modified'] = new Date(at).toUTCString();
  if (key === 'swpc-3day') {
    const d = new Date(at);
    const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    e.body = e.body.replace(/:Issued: .*/, `:Issued: ${d.getUTCFullYear()} ${mon} ${String(d.getUTCDate()).padStart(2, '0')} ${isoZ(at).slice(11, 16).replace(':', '')} UTC`);
  }
  if (key.startsWith('om-meta-')) e.body = setInit(e.body, at);
  es.set(key, e);
  if (key === 'om-ensemble') aged(es, 'om-meta-ecmwf_ifs025_ensemble', hours);
}

interface Case { drop?: string[]; failures?: Snapshot['failures']; sections?: SectionId[]; edit?: (es: Map<string, SnapshotEntry>) => void; storm?: boolean }
/** The case's section snapshots as the phone receives them: framed as the Worker stores them, then decoded. */
function snapshots(c: Case = {}): Snapshot[] {
  const es = baseEntries(c.storm ?? true);
  c.edit?.(es);
  for (const k of c.drop ?? []) es.delete(k);
  return (c.sections ?? SECTIONS).map((section) => {
    const s: Snapshot = {
      schema: 1, section, fetchedAt: REF,
      entries: [...es.values()].filter((e) => SECTION_OF.get(e.key) === section),
      failures: (c.failures ?? []).filter((f) => SECTION_OF.get(f.key) === section),
    };
    return decodeSnapshot(encodeSnapshot(toRawSnapshot(s)), section)!;
  });
}
function run(c: Case = {}, p: TripPrefs = prefs(), now = REF): { b: Bundle; r: EvaluationResult } {
  const b = buildLive(snapshots(c), catalog, kpFile, now, { seedId: 'failure-injection' });
  return { b, r: evaluate(b, p, new Date(now)) };
}

// ─── What every result must satisfy, whatever was broken ───────────────────────────────────────────────
const NUMBERS = ['p', 'pLow', 'pHigh', 'pEval', 'evmMinutes', 'evmLow', 'evmHigh', 'leadMinutes'] as const;
function honest({ b, r }: { b: Bundle; r: EvaluationResult }): void {
  for (const e of r.ranked) {
    if (e.state === 'cant-tell') {
      expect({ site: e.siteId, ...Object.fromEntries(NUMBERS.map((k) => [k, e[k]])), window: e.window, leaveBy: e.leaveBy })
        .toEqual({ site: e.siteId, ...Object.fromEntries(NUMBERS.map((k) => [k, null])), window: null, leaveBy: null });
    } else {
      expect(e.p! >= 0 && e.p! <= 1 && e.pLow! <= e.p! && e.p! <= e.pHigh!, e.siteId).toBe(true);
    }
  }
  if (r.ranked.every((e) => e.state === 'cant-tell')) {
    expect(['cant-tell', 'stale']).toContain(r.appState);
    expect(r.headline).not.toMatch(/\d\s*%/);
  }
  // An issue time after the response was retrieved cannot be true: the data would be passed off as newer than it is.
  for (const p of b.provenance) {
    if (p.issuedAt && p.retrievedAt) expect(Date.parse(p.issuedAt) <= Date.parse(p.retrievedAt) + 5 * 60_000, `${p.id}: issued ${p.issuedAt}, retrieved ${p.retrievedAt}`).toBe(true);
  }
}

const used = (e: SiteEvaluation) => new Set(e.why.flatMap((w) => w.provenanceIds));
const fresh = (e: SiteEvaluation, id: string) => e.freshness.find((f) => f.provenanceId === id);
const inRange = (r: EvaluationResult) => r.ranked;

const BASE = run();
const QUIET = run({ storm: false });

it('the baseline is a fresh, active night: every input fresh, several sites Promising, no caps', () => {
  honest(BASE);
  for (const e of inRange(BASE.r)) {
    expect(e.freshness.filter((f) => f.status !== 'fresh').map((f) => f.provenanceId), e.siteId).toEqual([]);
    expect(e.flags).not.toContain('gfz-missing');
    expect(e.flags).not.toContain('no-climatology');
  }
  expect(inRange(BASE.r).filter((e) => e.state === 'promising').length).toBeGreaterThanOrEqual(3);
  expect(QUIET.r.ranked.every((e) => e.state === 'not-worth')).toBe(true);
});

// ─── Each provider key in turn ─────────────────────────────────────────────────────────────────────────
type Role = 'gfz' | 'swpc' | 'swpc-text' | 'alerts' | 'hp30' | 'meta' | 'forecast' | 'ensemble' | 'clim';
interface KeyDef { key: string; what: string; role: Role; prov: string[]; kind: keyof typeof M0.freshness | null }
const meta = (ds: string, prov: string): KeyDef => ({ key: `om-meta-${ds}`, what: `${ds} run metadata`, role: 'meta', prov: [prov], kind: 'cloud' });
const KEYS: KeyDef[] = [
  { key: 'gfz-kp-ensemble', what: 'GFZ Kp ensemble', role: 'gfz', prov: ['gfz-kp-ensemble'], kind: 'gfz' },
  { key: 'swpc-kp-forecast', what: 'SWPC Kp forecast', role: 'swpc', prov: ['swpc-kp-forecast'], kind: 'swpc' },
  { key: 'swpc-3day', what: 'SWPC 3-day forecast text', role: 'swpc-text', prov: ['swpc-kp-forecast'], kind: 'swpc' },
  { key: 'swpc-alerts', what: 'SWPC alerts', role: 'alerts', prov: [], kind: null },
  { key: 'gfz-hp30-recent', what: 'recent Hp30 observations', role: 'hp30', prov: [], kind: null }, // judged only in the nowcast regime (below)
  meta('cmc_gem_hrdps', 'om-gem'), meta('ncep_hrrr_conus', 'om-gfs'), meta('ncep_gfs013', 'om-gfs'), meta('ecmwf_ifs025_ensemble', 'om-ens'),
  { key: 'om-forecast', what: 'GEM/GFS cloud forecast', role: 'forecast', prov: ['om-gem', 'om-gfs'], kind: 'cloud' },
  { key: 'om-ensemble', what: 'ECMWF ensemble cloud', role: 'ensemble', prov: ['om-ens'], kind: 'cloud' },
  ...[2023, 2024, 2025].map((y): KeyDef => ({ key: `om-clim-era5-${y}`, what: `ERA5 sky climatology for ${y}`, role: 'clim', prov: [], kind: null })),
];

it('covers every key the live request set fetches', () => {
  expect(KEYS.map((k) => k.key).sort()).toEqual([...SECTION_OF.keys()].sort());
});

/** Hours old: halfway between the soft and hard limits, or an hour past the hard one (M0 holds minutes). */
const ageH = (k: KeyDef, which: 'soft' | 'hard') => {
  const [soft, hard] = k.kind ? M0.freshness[k.kind] : [480, 1500];
  return (which === 'soft' ? (soft + hard) / 2 : hard + 60) / 60;
};
const DRIFT: [RegExp, string, string][] = [
  [/^swpc-kp-forecast$/, '"kp":', '"kp_index":'], [/^swpc-3day$/, 'NOAA Kp index breakdown', 'NOAA Kp breakdown'], [/^swpc-alerts$/, '"message":', '"msg":'],
  [/^gfz-kp-ensemble$/, '"Time (UTC)":', '"Time":'], [/^gfz-hp30-recent$/, '"Hp30":', '"hp30":'],
  [/^om-meta-/, '"last_run_initialisation_time":', '"last_run_init_time":'], [/^om-(forecast|ensemble|clim-)/, '"hourly":', '"hourly_data":'],
];
const HTML = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1></body></html>';
const OLD_H = 26; // past every hard limit

type CaseId = 'absent' | 'failed-old' | 'html' | 'drift' | 'soft' | 'hard';
/** From the methodology. without: the input must not be used. undated: used, aged by retrieval ("issue time not stated"). */
type Outcome = 'without' | 'undated' | 'same' | 'aging' | 'partial-clim' | 'json-undated';
function expected(k: KeyDef, c: CaseId): Outcome {
  if (k.role === 'alerts' || k.role === 'hp30') return 'same'; // optional context; Hp30 counts only in the nowcast regime
  if (k.role === 'clim') return c === 'absent' || c === 'html' || c === 'drift' ? 'partial-clim' : 'same'; // history has no forecast age
  // A Kp JSON retrieved before the current 3-day text was issued cannot be that issue: undated, not filled from it.
  if (k.role === 'swpc' && c === 'soft') return 'json-undated';
  if (c === 'soft') return 'aging';
  if ((k.role === 'meta' || k.role === 'swpc-text') && (c === 'absent' || c === 'html' || c === 'drift')) return 'undated';
  return 'without';
}

function inject(k: KeyDef, c: CaseId): Case {
  switch (c) {
    case 'absent': return { drop: [k.key] };
    case 'failed-old': return { edit: (es) => aged(es, k.key, OLD_H), failures: [{ key: k.key, reason: k.key.length % 2 ? 'HTTP 429' : 'HTTP 500', at: REF }] };
    case 'html': return { edit: (es) => es.set(k.key, { ...es.get(k.key)!, body: HTML, headers: { 'content-type': 'text/html' } }) };
    case 'drift': {
      const [, from, to] = DRIFT.find(([re]) => re.test(k.key))!;
      return { edit: (es) => { const e = es.get(k.key)!; expect(e.body).toContain(from); es.set(k.key, { ...e, body: e.body.replaceAll(from, to) }); } };
    }
    case 'soft': case 'hard': return { edit: (es) => aged(es, k.key, ageH(k, c)) };
  }
}

function discloses(k: KeyDef, c: CaseId, { b, r }: { b: Bundle; r: EvaluationResult }): void {
  const text = b.disclosure.join('\n');
  if (c === 'absent') expect(b.disclosure).toContain(`Missing: ${k.what} (not fetched).`);
  if (c === 'html' || c === 'drift') expect(text).toContain(`Missing: ${k.what} (`);
  if (c === 'failed-old') {
    expect(b.disclosure.some((d) => d === `The latest fetch of ${k.key} failed (${k.key.length % 2 ? 'HTTP 429' : 'HTTP 500'} at ${REF}); the older response retrieved at ${isoZ(REF_MS - OLD_H * H)} is used.`)).toBe(true);
  }
  if ((c === 'soft' || c === 'hard') && k.kind) {
    const tag = c === 'soft' ? '(aging)' : '(out of date, not used)';
    for (const e of r.ranked) {
      for (const id of k.prov) {
        expect(`${e.siteId} ${id} ${fresh(e, id)?.status}`).toBe(`${e.siteId} ${id} ${c === 'soft' ? 'aging' : 'stale'}`);
        // A Can't-tell site gives one reason; the stale input stays listed in its freshness (the Sources list).
        if (e.state === 'cant-tell') expect(e.stateReasons[0], e.siteId).toMatch(/out of date/);
        else expect(e.risks.some((x) => x.text.endsWith(tag) && x.provenanceIds.includes(id)), `${e.siteId}: a risk names ${id}`).toBe(true);
      }
    }
  }
  if ((c === 'soft' || c === 'hard') && !k.kind) expect(text).toContain(isoZ(REF_MS - ageH(k, c) * H)); // the section line names its retrieval time
}

function outcome(k: KeyDef, o: Outcome, { b, r }: { b: Bundle; r: EvaluationResult }): void {
  const base = new Map(BASE.r.ranked.map((e) => [e.siteId, e]));
  expect(r.ranked.map((e) => e.siteId).sort()).toEqual([...base.keys()].sort());
  for (const e of r.ranked) {
    const was = base.get(e.siteId)!;
    const label = `${k.key} ${e.siteId}`;
    if (o === 'same') expect(`${e.state} ${e.p}`, label).toBe(`${was.state} ${was.p}`);
    if (o === 'partial-clim') {
      expect(e.flags, label).not.toContain('no-climatology');
      expect(e.state, label).not.toBe('cant-tell');
    }
    if (o === 'aging') {
      // Soft: still used, same chance; confidence loses its freshness point, so the state can only fall.
      expect(e.p, label).toBe(was.p);
      expect(e.confidence.factors.find((f) => f.name === 'freshness')?.score, label).toBe(Math.max(0, 2 - k.prov.length)); // §15.3
      expect(rank(e.state), label).toBeLessThanOrEqual(rank(was.state));
    }
    if (o === 'undated') expect(fresh(e, k.prov[0]!)?.text, label).toMatch(/issue time not stated/);
    if (o === 'json-undated') {
      // Still used (soft), aged from its own retrieval; the chance may change because no blocks are filled from the text.
      expect(fresh(e, 'swpc-kp-forecast')?.text, label).toMatch(/retrieved \(issue time not stated\)/);
      expect(e.confidence.factors.find((f) => f.name === 'freshness')?.score, label).toBe(1);
    }
    if (o === 'without') {
      for (const id of k.prov) expect(used(e).has(id), `${label} still uses ${id}`).toBe(false);
      // GEM/GFS gone: the ensemble cannot stand alone (it is scaled by their layers, §6), so no cloud forecast.
      if (k.role === 'forecast') expect(`${e.state}: ${e.stateReasons[0]}`, label).toBe('cant-tell: No usable cloud forecast for this site: the inputs are missing or out of date');
      else expect(e.state, label).not.toBe('cant-tell'); // another source of the same component remains
      if (k.role === 'gfz') {
        // §5.2: SWPC alone → capped at Conditions developing, confidence Low.
        expect(rank(e.state), label).toBeLessThanOrEqual(rank('developing'));
        expect(e.flags, label).toContain('gfz-missing');
        expect(e.confidence.level, label).toBe('low');
      }
      if (k.prov.includes('om-ens')) expect(e.flags, label).not.toContain('ens-total-cloud');
    }
  }
  if (o === 'undated') expect(b.provenance.find((p) => p.id === k.prov[0])?.issuedAt).toBeNull();
  if (o === 'json-undated') {
    const swpc = b.provenance.find((p) => p.id === 'swpc-kp-forecast')!;
    expect(swpc.issuedAt).toBeNull();
    expect(swpc.note).toContain('(the text was issued after this JSON was retrieved)');
    expect(b.provenance.some((p) => p.id === 'swpc-3day-text')).toBe(false); // no blocks taken from the text
  }
  if (o === 'without' && k.role === 'gfz') {
    expect(r.ranked.some((e) => rank(e.uncappedState) > rank('developing') && e.caps.includes('The GFZ activity ensemble is missing; the SWPC forecast alone has little skill beyond a day'))).toBe(true);
  }
}

const CASES: CaseId[] = ['absent', 'failed-old', 'html', 'drift', 'soft', 'hard'];
describe.each(KEYS)('$key', (k) => {
  for (const c of CASES) {
    const o = expected(k, c);
    it(`${c} → ${o}`, () => {
      const res = run(inject(k, c));
      honest(res);
      discloses(k, c, res);
      outcome(k, o, res);
    });
  }
});

// ─── Whole sections, both sources of a component, the bundle itself, climatology, nowcast, watches ─────
const reasons = (r: EvaluationResult) => [...new Set(r.ranked.map((e) => `${e.state}: ${e.stateReasons[0]}`))];
const NO_ACTIVITY = "cant-tell: No usable activity forecast: the inputs are missing or out of date";
const NO_SKY = "cant-tell: No usable cloud forecast for this site: the inputs are missing or out of date";

describe('whole sections and components', () => {
  it('all sections absent: every site Can\'t tell, and each section is named as missing', () => {
    const res = run({ sections: [] });
    honest(res);
    expect(reasons(res.r)).toEqual([NO_ACTIVITY]);
    const names = ['Space weather (NOAA SWPC, GFZ)', 'Cloud forecasts (Open-Meteo)', 'Ensemble cloud forecast (Open-Meteo ECMWF)', ...[1, 2, 3].map((n) => `Sky climatology ${n} of 3 (Open-Meteo ERA5)`)];
    for (const n of names) expect(res.b.disclosure).toContain(`${n}: no snapshot from the server.`);
  });

  it('space present but sky and ens absent: every site Can\'t tell for cloud, never a chance from climatology alone', () => {
    for (const sections of [['space', 'clim1', 'clim2', 'clim3'], ['space']] as SectionId[][]) {
      const res = run({ sections });
      honest(res);
      expect(reasons(res.r)).toEqual([NO_SKY]);
      expect(res.b.disclosure).toContain('Cloud forecasts (Open-Meteo): no snapshot from the server.');
    }
  });

  it('GFZ and SWPC both past their hard limits: Can\'t tell, though the Kp climatology is there', () => {
    const res = run({ edit: (es) => { aged(es, 'gfz-kp-ensemble', 13); aged(es, 'swpc-kp-forecast', 25); aged(es, 'swpc-3day', 25); } });
    honest(res);
    expect(reasons(res.r)).toEqual([NO_ACTIVITY]);
    expect(res.b.activity.scenarios.some((s) => s.kind === 'climatology')).toBe(true);
  });

  it('every input 4 h old (the live bundle past its 3-h limit): Can\'t tell everywhere, app state stale', () => {
    const res = run({}, prefs(), isoZ(REF_MS + 4 * H));
    honest(res);
    expect(res.r.appState).toBe('stale');
    expect(reasons(res.r)).toEqual(["cant-tell: Forecast data is 4 h old. Estimates are withheld until it updates"]);
    expect(res.r.ranked.every((e) => e.flags.includes('stale-bundle'))).toBe(true);
  });
});

describe('climatology absent (§15.8, §15.11)', () => {
  const tomorrow = prefs({ earliestDeparture: '2026-12-01T03:30:00Z' }); // window more than 24 h ahead
  const CAP = 'Too far ahead to rate higher without a historical baseline';

  it('caps confidence at Low and flags the missing baseline at every site', () => {
    const res = run({ sections: NO_CLIM });
    honest(res);
    expect(res.b.disclosure).toContain('Sky climatology 1 of 3 (Open-Meteo ERA5): no snapshot from the server.');
    for (const e of res.r.ranked.filter((x) => x.state !== 'cant-tell')) {
      expect(e.flags, e.siteId).toContain('no-climatology');
      expect(e.confidence.level, e.siteId).toBe('low');
    }
  });

  it('more than 24 h ahead, a site that would rate above Possible is capped at Possible; with climatology it is not', () => {
    const without = run({ sections: NO_CLIM }, tomorrow);
    const capped = without.r.ranked.filter((e) => e.caps.includes(CAP));
    expect(capped.length).toBeGreaterThan(0);
    for (const e of capped) {
      expect(rank(e.uncappedState), e.siteId).toBeGreaterThan(rank('possible'));
      expect(e.state, e.siteId).toBe('possible');
      expect(e.leadMinutes!, e.siteId).toBeGreaterThan(24 * 60);
    }
    expect(without.r.ranked.every((e) => rank(e.state) <= rank('possible'))).toBe(true);
    expect(run({}, tomorrow).r.ranked.some((e) => e.caps.includes(CAP))).toBe(false);
  });
});

describe('optional context: the nowcast and watches', () => {
  // Starting at a site: arrival within minutes, so the window is in the nowcast regime (§5.1, §15.12).
  const site = catalog.sites.find((s) => s.id === BASE.r.ranked.find((e) => e.state === 'promising')!.siteId)!;
  const atSite = prefs({ origin: { lat: site.lat, lon: site.lon } });
  const at = (c: Case) => run(c, atSite).r.ranked.find((e) => e.siteId === site.id)!;

  it('a fresh Hp30 is used as persistence; stale (past 30 min) or absent it is not, and the GFZ forecast still answers', () => {
    const ok = at({});
    expect(ok.regime).toBe('nowcast');
    expect(used(ok).has('gfz-hp30-recent')).toBe(true);
    for (const c of [{ edit: (es: Map<string, SnapshotEntry>) => aged(es, 'gfz-hp30-recent', 40 / 60) }, { drop: ['gfz-hp30-recent'] }]) {
      const e = at(c);
      expect(e.regime).toBe('nowcast');
      expect(used(e).has('gfz-hp30-recent')).toBe(false);
      expect(used(e).has('gfz-kp-ensemble')).toBe(true);
      expect(e.state).not.toBe('cant-tell');
    }
    expect(fresh(at({ edit: (es) => aged(es, 'gfz-hp30-recent', 40 / 60) }), 'gfz-hp30-recent')?.status).toBe('stale');
  });

  it('on a quiet night, absent, failed or malformed alerts and Hp30 never invent a storm', { timeout: 30_000 }, () => {
    for (const key of ['swpc-alerts', 'gfz-hp30-recent']) {
      const k = KEYS.find((x) => x.key === key)!;
      for (const c of CASES) {
        const { b, r } = run({ ...inject(k, c), storm: false });
        expect(r.ranked.map((e) => `${key}/${c} ${e.state}`)).toEqual(r.ranked.map(() => `${key}/${c} not-worth`));
        expect(b.watches.filter((w) => (w.maxG ?? 0) >= 1 && w.validTo !== null && Date.parse(w.validTo) > REF_MS)).toEqual([]);
      }
    }
  });
});
