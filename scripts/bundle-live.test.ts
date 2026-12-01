// Live builds from snapshots made of the recorded capture (no network): same scenarios as the recorded
// bundle, honest handling of missing, failed and stale inputs, and one request list shared with capture.ts.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SECTION_IDS, buildLive, buildRecorded as buildRecordedFrom, climRequests, encodeKpHistory, mlatDateFor, pointsFor, sectionRequests, toSnapshotEntry, type KpHistoryFile, type SectionId, type SiteCatalog, type Snapshot,
} from '../packages/bundle/src/index.ts';
import { judgeProvenance } from '../packages/core/src/freshness/index.ts';
import type { Bundle } from '../packages/core/src/types/index.ts';
import { buildRecorded, compactKpHistory } from './build-bundle.ts';
import { RAW, loadCatalog, loadKpHistory } from './lib/inputs.ts';
import { RawStore } from './lib/raw-store.ts';

const dir = readdirSync(RAW).filter((d) => d.startsWith('recorded-')).sort().at(-1)!;
const store = new RawStore(join(RAW, dir));
const ref = store.entries.map((e) => e.retrievedAt).sort().at(-1)!;
const catalog = loadCatalog();
const kpFile = compactKpHistory(loadKpHistory());
const seedId = `recorded-${dir}`; // the recorded bundle's climatology seed
const SECTIONS = SECTION_IDS;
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
  it('reproduces exactly the URLs and form bodies capture.ts sent for the recorded capture', () => {
    const captured = store.load('points')!; // capture time = the `now` every request was built from
    const specs = SECTIONS.flatMap((s) => sectionRequests(s, captured.retrievedAt, JSON.parse(captured.body)));
    expect(specs.map((r) => r.key)).toEqual([
      'swpc-kp-forecast', 'swpc-3day', 'swpc-alerts', 'gfz-kp-ensemble', 'gfz-hp30-recent',
      'om-meta-cmc_gem_hrdps', 'om-meta-ncep_hrrr_conus', 'om-meta-ncep_gfs013', 'om-forecast', 'om-meta-ecmwf_ifs025_ensemble', 'om-ensemble',
      'om-clim-era5-2023', 'om-clim-era5-2024', 'om-clim-era5-2025',
    ]);
    for (const r of specs) {
      const e = store.entries.find((x) => x.key === r.key)!;
      expect({ key: r.key, url: r.url, body: r.form ? new URLSearchParams(r.form).toString() : null }).toEqual({ key: r.key, url: e.url, body: e.requestBody });
    }
  });

  it('estimates Open-Meteo cost from the measured headers, scaled by point count', () => {
    const pts = pointsFor(catalog.sites);
    const cost = (n: number) => Object.fromEntries(SECTIONS.flatMap((s) => sectionRequests(s, ref, pts.slice(0, n))).map((r) => [r.key, r.estimatedCost]));
    for (const [key, c] of Object.entries(cost(31))) {
      const header = store.entries.find((e) => e.key === key)!.headers['x-ratelimit-cost'];
      expect(`${key}:${c}`).toBe(`${key}:${header === undefined ? 0 : Number(header)}`);
    }
    expect(cost(10)).toMatchObject({ 'om-forecast': 10, 'om-ensemble': 51, 'om-clim-era5-2025': 10, 'swpc-alerts': 0 });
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
