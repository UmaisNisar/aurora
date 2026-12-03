// Live builds from snapshots made of the recorded capture (no network): same scenarios as the recorded
// bundle, honest handling of missing, failed and stale inputs, and one request list shared with capture.ts.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildLive, sectionIdsFor, sectionInfo, buildRecorded as buildRecordedFrom, climRequests, encodeKpHistory, mlatDateFor, pointsFor, sectionRequests, TRIP_VARS, toSnapshotEntry, type KpHistoryFile, type SectionId, type SiteCatalog, type Snapshot,
} from '../packages/bundle/src/index.ts';
import { bundleSchema } from '../packages/bundle/src/schema.ts';
import { judgeProvenance } from '../packages/core/src/freshness/index.ts';
import type { Bundle } from '../packages/core/src/types/index.ts';
import { buildRecorded, compactKpHistory } from './build-bundle.ts';
import { RAW, ROOT, loadCatalog, loadKpHistory, loadLiveCatalog } from './lib/inputs.ts';
import { RawStore } from './lib/raw-store.ts';

const dir = readdirSync(RAW).filter((d) => d.startsWith('recorded-')).sort().at(-1)!;
const store = new RawStore(join(RAW, dir));
const ref = store.entries.map((e) => e.retrievedAt).sort().at(-1)!;
const catalog = loadCatalog();
const kpFile = compactKpHistory(loadKpHistory());
const seedId = `recorded-${dir}`; // the recorded bundle's climatology seed
const SECTIONS = sectionIdsFor(catalog.sites.length);
const NO_CLIM: SectionId[] = ['space', 'sky', 'ens'];

/** The recorded capture as the section snapshots the server would have stored. */
function snapshots(over: { drop?: string[]; patch?: Record<string, Partial<Snapshot['entries'][number]>>; failures?: Snapshot['failures']; sections?: SectionId[] } = {}): Snapshot[] {
  const points = pointsFor(catalog.sites);
  return (over.sections ?? SECTIONS).map((section) => ({
    schema: 1, section, fetchedAt: ref,
    entries: sectionRequests(section, ref, points)
      .filter((r) => !over.drop?.includes(r.key))
      .map((r) => ({ ...toSnapshotEntry(r.key, store.load(r.key)!), ...over.patch?.[r.key] })),
    failures: (over.failures ?? []).filter((f) => sectionRequests(section, ref, points).some((r) => r.key === f.key)),
  }));
}
const live = (s: Snapshot[], o: { catalog?: SiteCatalog; kp?: KpHistoryFile; now?: string; seed?: string | null } = {}) =>
  buildLive(s, o.catalog ?? catalog, o.kp ?? kpFile, o.now ?? ref, o.seed === null ? {} : { seedId: o.seed ?? seedId });
const prov = (b: Bundle, id: string) => b.provenance.find((p) => p.id === id);
const skyIds = (b: Bundle) => new Set(b.sites.flatMap((s) => s.sky.scenarios.map((x) => x.id.replace(/-\d+$/, '-N'))));

let recorded: Bundle;
let fromSnapshots: Bundle;
beforeAll(() => {
  recorded = buildRecorded(dir);
  fromSnapshots = live(snapshots());
}, 60_000);

describe('buildLive from the recorded capture', () => {
  it('gives the same scenarios, watches and sites as the recorded bundle', () => {
    expect(fromSnapshots.mode).toBe('live');
    expect(fromSnapshots.referenceNow).toBe(recorded.referenceNow);
    expect(fromSnapshots.activity).toEqual(recorded.activity);
    expect(fromSnapshots.watches).toEqual(recorded.watches);
    expect(fromSnapshots.sites).toEqual(recorded.sites);
  });

  it('labels every fetched input live and keeps history observed, sites recorded and mlat derived', () => {
    const expected = (id: string, origin: string) => (id.startsWith('clim-') || id === 'osm-sites' || id === 'aacgm' ? origin : 'live');
    expect(fromSnapshots.provenance.map((p) => p.id)).toEqual(recorded.provenance.map((p) => p.id));
    for (const p of recorded.provenance) {
      const l = prov(fromSnapshots, p.id)!;
      expect(`${p.id}:${l.origin}`).toBe(`${p.id}:${expected(p.id, p.origin)}`);
      expect({ ...l, origin: null, note: null }).toEqual({ ...p, origin: null, note: null });
    }
  });

  it('says it is live and where each section came from', () => {
    expect(fromSnapshots.label).toMatch(/^Live, built /);
    expect(fromSnapshots.disclosure[0]).toMatch(/^Live data: /);
    expect(fromSnapshots.disclosure.join('\n')).not.toMatch(/recorded/i);
    const clim = [1, 2, 3].map((n) => `Sky climatology ${n} of 3 (Open-Meteo ERA5): 1 response retrieved`);
    for (const name of ['Space weather (NOAA SWPC, GFZ): 5 responses', 'Cloud forecasts (Open-Meteo): 4 responses', 'Ensemble cloud forecast (Open-Meteo ECMWF): 2 responses', ...clim]) {
      expect(fromSnapshots.disclosure.some((d) => d.startsWith(name))).toBe(true);
    }
  });
});

describe('missing, failed and stale inputs', () => {
  it('a missing key is disclosed and leaves its scenarios out, inventing nothing', () => {
    const b = live(snapshots({ drop: ['om-ensemble'] }));
    expect(b.disclosure).toContain('Missing: ECMWF ensemble cloud (not fetched).');
    expect(prov(b, 'om-ens')).toBeUndefined();
    expect(skyIds(b).has('ens-N')).toBe(false);
    expect(skyIds(b).has('gem')).toBe(true);
  });

  it('a failed (non-200) response is disclosed with the provider status and never parsed', () => {
    const b = live(snapshots({ patch: { 'om-forecast': { status: 503, body: '{"error":true,"reason":"Service unavailable"}' } } }));
    expect(b.disclosure).toContain('Missing: GEM/GFS cloud forecast (HTTP 503: Service unavailable).');
    expect(skyIds(b).has('gem') || skyIds(b).has('gfs')).toBe(false);
    expect(prov(b, 'om-gem')).toBeUndefined();
  });

  it('a failure with no earlier good response says the latest fetch failed', () => {
    const b = live(snapshots({ drop: ['swpc-alerts'], failures: [{ key: 'swpc-alerts', reason: 'HTTP 502', at: '2026-11-30T02:50:00Z' }] }));
    expect(b.disclosure).toContain('Missing: SWPC alerts (latest fetch failed: HTTP 502 at 2026-11-30T02:50:00Z).');
    expect(b.watches).toEqual([]);
  });

  it('a stale entry keeps its own retrievedAt, and a failed refresh of it is disclosed', () => {
    const old = '2026-11-28T03:00:00Z';
    const b = live(snapshots({ patch: { 'gfz-hp30-recent': { retrievedAt: old } }, failures: [{ key: 'gfz-hp30-recent', reason: 'network error', at: ref }] }));
    expect(prov(b, 'gfz-hp30-recent')?.retrievedAt).toBe(old);
    expect(b.disclosure).toContain(`The latest fetch of gfz-hp30-recent failed (network error at ${ref}); the older response retrieved at ${old} is used.`);
  });

  it('run metadata newer than the data it labels gives no issue time, so the data ages from retrievedAt', () => {
    const later = (key: string) => ({ body: JSON.stringify({ ...JSON.parse(store.load(key)!.body), last_run_initialisation_time: Date.parse('2026-11-30T23:00:00Z') / 1000 }) });
    const b = live(snapshots({ patch: { 'om-meta-cmc_gem_hrdps': later('om-meta-cmc_gem_hrdps'), 'om-meta-ecmwf_ifs025_ensemble': later('om-meta-ecmwf_ifs025_ensemble') } }));
    for (const id of ['om-gem', 'om-ens']) {
      const p = prov(b, id)!;
      expect(p).toMatchObject({ issuedAt: null, retrievedAt: '2026-11-30T03:00:50Z'.replace('50', id === 'om-ens' ? '51' : '50') });
      expect(p.issuedAtBasis).toBeUndefined();
      expect(p.note).toContain('Run metadata is newer than this data; issue time unknown.');
      // Engine view 20 h later: aged from retrieval (about 20 h), never from the later run (about 4 h).
      const f = judgeProvenance(p, 'cloud', Date.parse('2026-12-01T03:00:00Z'));
      expect(f.ageMinutes).toBeGreaterThan(19 * 60);
      expect(f.text).toContain('retrieved (issue time not stated)');
    }
    expect(prov(b, 'om-gfs')).toMatchObject({ issuedAtBasis: 'stated', issuedAt: prov(fromSnapshots, 'om-gfs')!.issuedAt });
  });

  it('inputs too old to cover the window are dropped and disclosed instead of failing the build', () => {
    const later = new Date(Date.parse(ref) + 4 * 86_400_000).toISOString().replace('.000Z', 'Z');
    const b = live(snapshots({ sections: NO_CLIM }), { now: later });
    expect(b.disclosure.some((d) => /^Dropped: activity scenario swpc /.test(d))).toBe(true);
    expect(b.disclosure.some((d) => /^Dropped: sky scenario gem has no values for this window at 31 site/.test(d))).toBe(true);
    for (const s of b.activity.scenarios) expect(s.kp3h.some((v) => v !== null)).toBe(true);
    for (const site of b.sites) for (const s of site.sky.scenarios) expect(s.total.some((v) => v !== null)).toBe(true);
  });

  it('without a clim snapshot there is no sky climatology, and the activity climatology stays', () => {
    const b = live(snapshots({ sections: NO_CLIM }));
    expect(b.sites.every((s) => s.sky.scenarios.every((x) => x.kind !== 'climatology'))).toBe(true);
    expect(prov(b, 'clim-sky')).toBeUndefined();
    for (const n of [1, 2, 3]) expect(b.disclosure).toContain(`Sky climatology ${n} of 3 (Open-Meteo ERA5): no snapshot from the server.`);
    expect(b.activity.scenarios.filter((s) => s.kind === 'climatology')).toHaveLength(60);
  });

  it('rejects Open-Meteo batches requested for a different site list (they are matched by order)', () => {
    const fewer = { ...catalog, sites: catalog.sites.slice(1) };
    const b = live(snapshots(), { catalog: fewer });
    expect(b.disclosure).toContain('Missing: GEM/GFS cloud forecast (requested for a different site list than this app has).');
    expect(b.sites.every((s) => s.sky.scenarios.length === 0)).toBe(true);
  });
});

describe('issuedAt and magnetic latitude', () => {
  it('issuedAt is the newest retrievedAt of the entries used, so a later offline rebuild is not newly issued', () => {
    const newest = climRequests(ref, pointsFor(catalog.sites)).map((r) => store.entries.find((e) => e.key === r.key)!.retrievedAt).sort().at(-1);
    expect(fromSnapshots.issuedAt).toBe(newest);
    expect(fromSnapshots.issuedAt).toBe(ref); // the clim batch finished the capture
    const tomorrow = '2026-12-01T03:00:00Z';
    expect(live(snapshots(), { now: tomorrow }).issuedAt).toBe(ref);
    expect(live(snapshots({ sections: ['space'] })).issuedAt).toBe('2026-11-30T03:00:49Z');
  });

  const mlatAt = (now: string) => {
    const b = live([], { now });
    return { b, mlat: b.sites[0]!.mlat, note: prov(b, 'aacgm')!.note };
  };
  const site0 = catalog.sites[0]!.mlatByDate!;

  it('live uses the nearest computed date (earlier on a tie) and says which', () => {
    const r = mlatAt('2026-12-20T03:00:00Z'); // 1 Jan is 12 days away, 1 Dec 19
    expect(r.mlat).toBe(site0['2027-01-01']);
    expect(r.note).toBe('Computed for 2027-01-01, the nearest computed date (about 12 days from 2026-12-20); AACGM latitude drifts about 0.1° a year.');
    expect(r.b.disclosure).toContain('Magnetic latitude: computed for 2027-01-01, the nearest computed date to 2026-12-20 (about 12 days away).');
    expect(mlatAt('2026-12-16T12:00:00Z').mlat).toBe(site0['2026-12-01']); // exactly midway
    expect(mlatAt('2026-11-30T03:00:00Z').note).toBe('Computed for 2026-11-30.'); // values are computed at 00:00Z
  });

  it('live has no magnetic latitude more than 45 days from the last computed date', () => {
    expect(Object.keys(site0).sort().at(-1)).toBe('2028-12-01');
    expect(mlatAt('2029-01-14T23:00:00Z').mlat).toBe(site0['2028-12-01']); // 44.96 days
    const past = mlatAt('2029-01-15T03:00:00Z'); // 45.1 days
    expect(past.b.sites.every((s) => s.mlat === null)).toBe(true);
    expect(past.note).toBe('Not computed within 45 days of 2029-01-15.');
    expect(past.b.disclosure).toContain('Magnetic latitude is not computed within 45 days of 2029-01-15 at 31 sites; those sites show "Can\'t tell".');
  });

  it('recorded and replay keep their exact date even when a nearby date exists', () => {
    expect(mlatDateFor(catalog.sites, '2026-12-20T03:00:00Z', false)).toBe('2026-12-20');
    expect(recorded.provenance.find((p) => p.id === 'aacgm')?.note).toBe('Computed for 2026-11-30.');
    // Without its exact date a recorded bundle has no magnetic latitude, though 2026-12-01 is a day away.
    const without = { ...catalog, sites: catalog.sites.map((s) => ({ ...s, mlatByDate: Object.fromEntries(Object.entries(s.mlatByDate!).filter(([d]) => d !== '2026-11-30')) })) };
    expect(buildRecordedFrom(store, dir, without, loadKpHistory()).sites.every((s) => s.mlat === null)).toBe(true);
  });
});

describe('sectionRequests', () => {
  it('reproduces the URLs and form bodies capture.ts sent for the recorded capture (plus the later trip variables)', () => {
    const captured = store.load('points')!; // capture time = the `now` every request was built from
    const specs = SECTIONS.flatMap((s) => sectionRequests(s, captured.retrievedAt, JSON.parse(captured.body)));
    expect(specs.map((r) => r.key)).toEqual([
      'swpc-kp-forecast', 'swpc-3day', 'swpc-alerts', 'gfz-kp-ensemble', 'gfz-hp30-recent',
      'om-meta-cmc_gem_hrdps', 'om-meta-ncep_hrrr_conus', 'om-meta-ncep_gfs013', 'om-forecast', 'om-meta-ecmwf_ifs025_ensemble', 'om-ensemble',
      'om-clim-era5-2023', 'om-clim-era5-2024', 'om-clim-era5-2025',
    ]);
    for (const r of specs) {
      const e = store.entries.find((x) => x.key === r.key)!;
      // The capture predates the trip variables (Phase 5): its forecast request is today's without them.
      const form = r.form && r.key === 'om-forecast' ? { ...r.form, hourly: r.form.hourly!.split(',').filter((v) => !(TRIP_VARS as readonly string[]).includes(v)).join(',') } : r.form;
      expect({ key: r.key, url: r.url, body: form ? new URLSearchParams(form).toString() : null }).toEqual({ key: r.key, url: e.url, body: e.requestBody });
      if (r.key === 'om-forecast') expect(r.form!.hourly!.endsWith(`,${TRIP_VARS.join(',')}`)).toBe(true);
    }
  });

  it('estimates Open-Meteo cost from the measured headers, scaled by point count', () => {
    const pts = pointsFor(catalog.sites);
    const cost = (n: number) => Object.fromEntries(SECTIONS.flatMap((s) => sectionRequests(s, ref, pts.slice(0, n))).map((r) => [r.key, r.estimatedCost]));
    for (const [key, c] of Object.entries(cost(31))) {
      const header = store.entries.find((e) => e.key === key)!.headers['x-ratelimit-cost'];
      // The capture's forecast was 10 series (weight 1); with the trip variables it is 14 (measured 1.4 a point).
      const expected = header === undefined ? 0 : key === 'om-forecast' ? Math.round(Number(header) * 14) / 10 : Number(header);
      expect(`${key}:${c}`).toBe(`${key}:${expected}`);
    }
    expect(cost(10)).toMatchObject({ 'om-forecast': 14, 'om-ensemble': 51, 'om-clim-era5-2025': 10, 'swpc-alerts': 0 });
  });
});

describe('activity climatology from the compact kp-history.json', () => {
  it('holds exactly the definitive values of the raw file from its start on', () => {
    const raw = loadKpHistory();
    const from = Date.parse(kpFile.start);
    const kept = [...raw.byTime].filter(([t]) => t >= from);
    expect(kept.length).toBeGreaterThan(30 * 365 * 8);
    let n = 0;
    for (let i = 0; i < kpFile.values.length; i++) if (kpFile.values[i] !== '.') n++;
    expect(n).toBe(kept.length);
  });

  it('samples the same nights as the full 1990–now history, also across New Year', () => {
    const full = encodeKpHistory(loadKpHistory(), 0);
    expect(Date.parse(full.start)).toBeLessThan(Date.parse(kpFile.start));
    for (const now of [ref, '2026-12-28T23:00:00Z', '2027-01-03T23:00:00Z']) {
      const act = (kp: KpHistoryFile) => live([], { kp, now, seed: 'same' }).activity.scenarios;
      expect(act(kpFile)).toEqual(act(full));
      expect(act(kpFile)).toHaveLength(60);
    }
  });

  it('defaults to one climatology sample per night, so rebuilds within a block do not reshuffle it', () => {
    const at = (now: string) => live([], { now, seed: null }).activity.scenarios.map((s) => s.id);
    expect(at('2026-11-30T22:05:00Z')).toEqual(at('2026-11-30T22:55:00Z'));
  });
});

describe('point shards (a synthetic 62-site catalog)', () => {
  // Sites 32–62 are the seed sites moved 0.01° north with new ids. Their shard serves the captured bodies (matched by
  // order) with a request body naming their own points, as the Worker would store them.
  // Like the pipeline's own sites: flagged `pipeline`, access labelled by rule and never checked by hand.
  const extra = catalog.sites.map((s, i) => ({
    ...s, id: `on-${1001 + i}`, lat: Math.round((s.lat + 0.01) * 1e5) / 1e5, flags: ['pipeline'],
    access: { ...s.access, status: 'public-parking-hours-unknown' as const, note: 'Public parking, hours unknown', sourceUrl: null, checkedAt: null },
  }));
  const cat62: SiteCatalog = { ...catalog, siteSetVersion: 'test-62', sites: [...catalog.sites, ...extra] };
  const pts62 = pointsFor(cat62.sites);
  const OLD = '2026-11-28T03:00:00Z';
  const sharded = (o: { drop?: SectionId[]; old?: SectionId[]; swap?: SectionId[] } = {}): Snapshot[] =>
    sectionIdsFor(62).filter((s) => !o.drop?.includes(s)).map((section) => ({
      schema: 1, section, fetchedAt: ref, failures: [],
      entries: sectionRequests(section, ref, pts62).map((r) => {
        const e = toSnapshotEntry(r.key, store.load(r.key)!);
        const body = new URLSearchParams(e.requestBody ?? '');
        // swap: the batch names shard 1's points, as if another shard's data were served under this id
        const form = o.swap?.includes(section) ? sectionRequests('sky', ref, pts62).find((x) => x.form)!.form! : r.form;
        if (form) for (const k of ['latitude', 'longitude']) body.set(k, form[k]!);
        return { ...e, requestBody: r.form ? body.toString() : e.requestBody, ...(o.old?.includes(section) ? { retrievedAt: OLD } : {}) };
      }),
    }));
  const build = (snaps: Snapshot[]) => live(snaps, { catalog: cat62 });
  const site = (b: Bundle, id: string) => b.sites.find((s) => s.id === id)!;
  const pids = (b: Bundle, id: string) => [...new Set(site(b, id).sky.scenarios.map((x) => x.provenanceId))].sort();
  let full: Bundle;
  beforeAll(() => { full = build(sharded()); }, 60_000);

  it('builds every site from its own shard, with per-shard provenance', () => {
    expect(full.sites).toHaveLength(62);
    expect(pids(full, 'on-0001')).toEqual(['clim-sky', 'om-ens', 'om-gem', 'om-gfs']);
    expect(pids(full, 'on-1001')).toEqual(['clim-sky-2', 'om-ens-2', 'om-gem-2', 'om-gfs-2']);
    // Same captured bodies by position: the twin sites get the same values, under their own shard's provenance.
    const vals = (id: string) => site(full, id).sky.scenarios.map((x) => [x.id, x.total]);
    expect(vals('on-1001')).toEqual(vals('on-0001'));
  });

  it('a missing shard leaves only its own sites without that input, disclosed, never filled from another shard', () => {
    const b = build(sharded({ drop: ['sky2'] }));
    expect(b.disclosure).toContain('Cloud forecasts (Open-Meteo), part 2: no snapshot from the server.');
    expect(b.disclosure).toContain('Missing: GEM/GFS cloud forecast for forecast sites 32–62 (not fetched).');
    for (const s of b.sites) {
      const det = s.sky.scenarios.filter((x) => x.kind === 'deterministic').length;
      expect(`${s.id}:${det}`).toBe(`${s.id}:${s.id.startsWith('on-1') ? 0 : 2}`);
    }
    expect(b.sites.slice(0, 31)).toEqual(full.sites.slice(0, 31));
    expect(prov(b, 'om-gem-2')).toBeUndefined();
  });

  it("a stale shard ages only its own sites; a batch for another shard's points is refused", () => {
    const b = build(sharded({ old: ['sky2'] }));
    const now = Date.parse(ref);
    expect(judgeProvenance(prov(b, 'om-gem-2')!, 'cloud', now).status).toBe('stale');
    expect(judgeProvenance(prov(b, 'om-gem')!, 'cloud', now).status).not.toBe('stale');
    expect(pids(b, 'on-1001')).toContain('om-gem-2');
    expect(pids(b, 'on-0001')).not.toContain('om-gem-2');
    const swapped = build(sharded({ swap: ['ens2'] }));
    expect(swapped.disclosure).toContain('Missing: ECMWF ensemble cloud for forecast sites 32–62 (requested for a different site list than this app has).');
    expect(site(swapped, 'on-1001').sky.scenarios.some((x) => x.kind === 'ensemble')).toBe(false);
    expect(site(swapped, 'on-0001').sky.scenarios.some((x) => x.kind === 'ensemble')).toBe(true);
  });

  it("cites the live catalog's own sources and never claims every site was hand-picked; the seed catalog keeps its record", () => {
    const sources = [
      { name: 'osm', title: 'OpenStreetMap, Geofabrik Ontario extract', url: 'https://download.geofabrik.de/north-america/canada/ontario-latest.osm.pbf', retrievedAt: '2026-12-03T04:54:41Z', licence: 'ODbL 1.0', dataTimestamp: '2026-12-01T20:58:13Z' },
      { name: 'cpcad', title: 'CPCAD 2025', url: 'https://example.test/cpcad.zip', retrievedAt: '2026-12-03T04:29:15Z', licence: 'Open Government Licence - Canada' },
    ];
    const b = build([...sharded()].filter((x) => x.section === 'space')).provenance; // sites need no weather
    const withSources = live(sharded().filter((x) => x.section === 'space'), { catalog: { ...cat62, sources } }).provenance;
    const osm = withSources.find((p) => p.id === 'osm-sites')!;
    expect(osm).toMatchObject({ provider: 'OpenStreetMap', url: sources[0]!.url, retrievedAt: '2026-12-03T04:54:41Z', issuedAt: '2026-12-01T20:58:13Z', licence: 'ODbL 1.0' });
    expect(osm.product).toContain('Geofabrik');
    expect(osm.note).toContain('31 of the 62 sites are the hand-picked seed list');
    expect(osm.note).toContain('The other 31 were selected by the destination pipeline and labelled by rules from OpenStreetMap tags');
    expect(withSources.find((p) => p.id === 'sites-cpcad')).toMatchObject({ provider: 'CPCAD 2025', licence: 'Open Government Licence - Canada', component: 'site' });
    expect(withSources.filter((p) => p.component === 'site').some((p) => /Hand-picked|Overpass/.test(`${p.product} ${p.note ?? ''}`))).toBe(false);
    // No sources (the frozen seed catalog of recorded and replay bundles): exactly the record from before.
    for (const pv of [b, recorded.provenance]) {
      expect(pv.find((p) => p.id === 'osm-sites')).toMatchObject({ product: 'Overpass API (seed sites)', note: expect.stringMatching(/^Hand-picked mapped stopping places/) });
    }
  });

  it('ignores sections the catalog does not use', () => {
    const extraShard = sharded().filter((s) => sectionInfo(s.section).shard === 1).map((s) => ({ ...s, section: s.section === 'sky2' ? 'sky3' as const : s.section }));
    const b = live([...snapshots(), ...extraShard.filter((s) => s.section === 'sky3')]);
    expect(b.disclosure.join('\n')).not.toMatch(/part 3/);
    expect(b.sites).toEqual(fromSnapshots.sites);
  });
});

describe('the live catalog (data/sites/forecast-sites.json)', () => {
  const file = (body: unknown) => {
    const f = join(mkdtempSync(join(tmpdir(), 'catalog-')), 'forecast-sites.json');
    writeFileSync(f, JSON.stringify(body));
    return f;
  };
  const seed = JSON.parse(readFileSync(join(ROOT, 'data/sites/seed-sites.json'), 'utf8')) as { generatedAt: string; sites: SiteCatalog['sites'] };
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...seed.sites[i % seed.sites.length]!, id: `on-${String(2001 + i)}` }));
  const osm = { name: 'osm', title: 'OSM extract', url: 'https://example.test/x.pbf', retrievedAt: '2026-12-03T04:54:41Z', licence: 'ODbL 1.0', dataTimestamp: '2026-12-01T20:58:13Z' };
  const top = { schema: 1, siteSetVersion: 'v-test', generatedAt: seed.generatedAt, sources: [osm], licence: 'ODbL 1.0' };

  it('is read with its version, and refused when it is invalid or larger than the scheduled shards', () => {
    expect(loadLiveCatalog(file({ ...top, sites: many(93) }))).toMatchObject({ siteSetVersion: 'v-test', osm: null, sources: [osm], sites: { length: 93 } });
    expect(() => loadLiveCatalog(file({ ...top, sources: [], sites: many(2) }))).toThrow(/must include the OpenStreetMap extract/);
    expect(() => loadLiveCatalog(file({ ...top, sources: [{ ...osm, retrievedAt: '2026-12-03T04:54:41.123Z' }], sites: many(2) }))).toThrow(/ISO retrievedAt/);
    expect(() => loadLiveCatalog(file({ ...top, sites: many(94) }))).toThrow(/94 forecast sites need 4 point shards/);
    expect(() => loadLiveCatalog(file({ ...top, sites: [...many(2), many(1)[0]] }))).toThrow(/duplicate site ids/);
    expect(() => loadLiveCatalog(file({ ...top, siteSetVersion: undefined, sites: many(2) }))).toThrow(/siteSetVersion/);
    expect(() => loadLiveCatalog(file({ ...top, sites: [{ ...many(1)[0], lat: 12 }] }))).toThrow(/site 0 is invalid/);
  });
});


describe('trip weather (temperature and wind per slot)', () => {
  /** The recorded forecast with temperature/wind added for `models`, as a request with those variables would return. */
  const withWeather = (models: string[]) => {
    const locs = JSON.parse(store.load('om-forecast')!.body) as { hourly: Record<string, unknown[]> }[];
    for (const [i, loc] of locs.entries()) {
      const n = loc.hourly.time!.length;
      for (const m of models) {
        loc.hourly[`temperature_2m_${m}`] = Array.from({ length: n }, (_, h) => (h === 5 ? null : -10 + i + h / 10));
        loc.hourly[`wind_speed_10m_${m}`] = Array.from({ length: n }, (_, h) => 12 + h);
      }
    }
    return live(snapshots({ patch: { 'om-forecast': { body: JSON.stringify(locs) } } }));
  };

  it('is absent when the forecast has no such variables (recorded captures, replays), never invented', () => {
    expect(fromSnapshots.sites.every((s) => s.weather === undefined)).toBe(true);
    expect(recorded.sites.every((s) => !('weather' in s))).toBe(true);
    expect(fromSnapshots.disclosure.some((d) => d.startsWith('Weather:'))).toBe(false);
  });

  it('gives one value per slot from GEM with its provenance, null where the model has none', () => {
    const b = withWeather(['gem_seamless', 'gfs_seamless']);
    const site = b.sites[1]!;
    expect(site.weather!.provenanceId).toBe('om-gem');
    expect(site.weather!.temperatureC).toHaveLength(b.slots);
    expect(site.weather!.windKmh).toHaveLength(b.slots);
    const locs = JSON.parse(store.load('om-forecast')!.body) as { hourly: { time: string[] } }[];
    const hourOf = (slot: number) => locs[1]!.hourly.time.indexOf(new Date(Date.parse(b.slotStart) + slot * 1_800_000).toISOString().slice(0, 13) + ':00');
    for (const slot of [0, 1, 2, 40]) {
      const h = hourOf(slot); // the hour holding the slot's start (both half-hour slots share it)
      expect(h).toBeGreaterThanOrEqual(0);
      expect(site.weather!.temperatureC[slot]).toBe(h === 5 ? null : -10 + 1 + h / 10);
      expect(site.weather!.windKmh[slot]).toBe(12 + h);
    }
    expect(b.disclosure).toContain(`Weather: temperature at 2 m and wind at 10 m from the same deterministic forecast (GEM, else GFS) at ${b.sites.length} of ${b.sites.length} sites.`);
  });

  it('is refused by the bundle schema with the wrong slot count or an unknown provenance', () => {
    const b = withWeather(['gem_seamless']);
    const w = b.sites[0]!.weather!;
    const bad = (weather: typeof w) => bundleSchema.safeParse({ ...b, sites: [{ ...b.sites[0]!, weather }, ...b.sites.slice(1)] }).success;
    expect(bad(w)).toBe(true);
    expect(bad({ ...w, windKmh: w.windKmh.slice(1) })).toBe(false);
    expect(bad({ ...w, provenanceId: 'om-nowhere' })).toBe(false);
    expect(bad({ ...w, temperatureC: w.temperatureC.map(() => 99) })).toBe(false);
  });

  it('falls back to GFS as a whole (never mixing models per site)', () => {
    const b = withWeather(['gfs_seamless']);
    expect(new Set(b.sites.map((s) => s.weather?.provenanceId))).toEqual(new Set(['om-gfs']));
  });
});
