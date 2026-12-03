import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL_SECTION_IDS, buildLive, encodeSnapshot, SNAPSHOT_CONTENT_TYPE, toRawSnapshot, type KpHistoryFile, type SectionId, type SiteCatalog, type Snapshot } from '@aurora/bundle';
import { captureCatalog, captureSnapshot, CAPTURE_NEWEST, CAPTURE_SECTIONS } from '../../e2e/live-fixture.ts';
import { validateBundle } from '../data/validate.ts';
import { DEFAULT_PREFS, parsePrefs, toTripPrefs } from '../prefs/prefs.ts';
import { haversineKm, type Bundle } from '@aurora/core';
import { evaluateMemo } from '../data/useAppData.ts';
import { cachedDriveTimes, driveCell, DRIVE_MAX_AGE_MS, parseDriveTimes, requestDriveTimes, routedDrive, saveDriveTimes, usableDriveTimes, type DriveTimes } from './driveTimes.ts';
import { liveLine } from './status.ts';
import { liveDataFrom, liveNowMs, newestRetrievedAt } from './now.ts';
import { dueSections, neverChecked, REVALIDATE_MS } from './schedule.ts';
import { FALLBACK_HEADER, LiveSync, nextStep } from './sync.ts';

const MIN = 60_000;
const snap = (section: SectionId, fetchedAt: string, retrievedAt = fetchedAt): Snapshot => ({
  schema: 1, section, fetchedAt, failures: [],
  entries: [{ key: `${section}-a`, url: 'https://example.test/a', requestBody: null, status: 200, retrievedAt, headers: {}, body: '{}' }],
});

describe('the engine clock for live data', () => {
  const newest = '2026-11-30T03:00:00Z';
  const t = Date.parse(newest);
  it('never runs behind the newest retrievedAt (a phone clock that is slow)', () => {
    expect(liveNowMs(t - 7 * MIN, newest)).toBe(t);
  });
  it('follows the device clock when it is later, so data still ages', () => {
    expect(liveNowMs(t + 90 * MIN, newest)).toBe(t + 90 * MIN);
  });
  it('falls back to the device clock without a usable time', () => {
    expect(liveNowMs(t, null)).toBe(t);
    expect(liveNowMs(t, 'garbage')).toBe(t);
  });
  it('takes the newest entry across sections, not the fetch-run time', () => {
    const a = snap('space', '2026-11-30T03:10:00Z', '2026-11-30T02:00:00Z');
    const b = snap('sky', '2026-11-30T03:05:00Z', '2026-11-30T03:04:00Z');
    expect(newestRetrievedAt([a, b])).toBe('2026-11-30T03:04:00Z');
    expect(newestRetrievedAt([])).toBeNull();
  });
});

describe('revalidation schedule', () => {
  const t0 = 1_000_000_000;
  it('asks for everything first, and nothing while the page is hidden', () => {
    expect(dueSections(neverChecked(), t0, true)).toEqual([...ALL_SECTION_IDS]); // the live worker keeps the catalog's own
    expect(dueSections(neverChecked(), t0, false)).toEqual([]);
  });
  it('space every 5 min, every sky and ens shard every 30 min, each clim year and shard every 6 h', () => {
    const last = Object.fromEntries(ALL_SECTION_IDS.map((s) => [s, t0])) as ReturnType<typeof neverChecked>;
    expect(dueSections(last, t0 + 5 * MIN - 1, true)).toEqual([]);
    expect(dueSections(last, t0 + 5 * MIN, true)).toEqual(['space']);
    expect(dueSections(last, t0 + 30 * MIN, true)).toEqual(['space', 'sky', 'sky2', 'sky3', 'ens', 'ens2', 'ens3']);
    expect(REVALIDATE_MS.clim1).toBe(6 * 60 * MIN);
    expect(REVALIDATE_MS.clim3c).toBe(REVALIDATE_MS.clim1);
    expect(dueSections(last, t0 + REVALIDATE_MS.clim1, true)).toEqual([...ALL_SECTION_IDS]);
  });
});

/** A fake /v1/snapshot server: per-section responder, recording every request. */
function fakeServer() {
  const calls: { url: string; ifNoneMatch: string | null }[] = [];
  const answer: Partial<Record<SectionId, () => Response>> = {};
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ifNoneMatch: new Headers(init?.headers).get('If-None-Match') });
    const r = answer[url.split('/').pop() as SectionId];
    if (!r) throw new TypeError('Failed to fetch');
    return r();
  }) as typeof fetch;
  /** The snapshot as the Worker stores and serves it: framed, text/plain. */
  const serve = (s: Snapshot, etag: string, extra: Record<string, string> = {}) => () =>
    new Response(encodeSnapshot(toRawSnapshot(s)), { status: 200, headers: { ETag: etag, 'Content-Type': SNAPSHOT_CONTENT_TYPE, ...extra } });
  /** The format stored before framing: the plain JSON of the snapshot. */
  const legacy = (s: Snapshot, etag: string) => () =>
    new Response(JSON.stringify(s), { status: 200, headers: { ETag: etag, 'Content-Type': 'application/json' } });
  const conditional = (s: Snapshot, etag: string) => () =>
    calls.at(-1)?.ifNoneMatch === etag ? new Response(null, { status: 304, headers: { ETag: etag } }) : serve(s, etag)();
  return { calls, answer, fetchFn, serve, legacy, conditional };
}

describe('conditional revalidation and rebuild-only-on-change', () => {
  it('sends If-None-Match and does not rebuild on 304', async () => {
    const srv = fakeServer();
    const space = snap('space', '2026-11-30T03:00:00Z');
    srv.answer.space = srv.conditional(space, '"space-1"');
    const sync = new LiveSync(srv.fetchFn);
    const first = await sync.refresh(['space']);
    expect(first).toMatchObject({ changed: true, notUpdating: false, outcomes: { space: 'new' } });
    expect(nextStep(false, first, sync.snapshots().length)).toBe('build');
    const second = await sync.refresh(['space']);
    expect(srv.calls[1]!.ifNoneMatch).toBe('"space-1"');
    expect(second).toMatchObject({ changed: false, outcomes: { space: 'same' } });
    expect(nextStep(true, second, sync.snapshots().length)).toBe('unchanged');
  });
  it('rebuilds when a new snapshot arrives, and not for the same one re-sent with its old ETag', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.sky = srv.serve(snap('sky', '2026-11-30T03:00:00Z'), '"sky-1"');
    await sync.refresh(['sky']);
    expect((await sync.refresh(['sky'])).changed).toBe(false);
    srv.answer.sky = srv.serve(snap('sky', '2026-11-30T04:00:00Z'), '"sky-2"');
    const r = await sync.refresh(['sky']);
    expect(r.changed).toBe(true);
    expect(nextStep(true, r, 1)).toBe('build');
    expect(sync.snapshots()[0]!.fetchedAt).toBe('2026-11-30T04:00:00Z');
  });
  it('a malformed or wrong-section body is not used; the last good snapshot stays', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"a"');
    await sync.refresh(['space']);
    srv.answer.space = srv.serve(snap('sky', '2026-11-30T04:00:00Z'), '"b"');
    expect(await sync.refresh(['space'])).toMatchObject({ changed: false, outcomes: { space: 'failed' } });
    srv.answer.space = () => new Response('{"schema":1,', { status: 200, headers: { ETag: '"c"' } });
    expect(await sync.refresh(['space'])).toMatchObject({ changed: false, outcomes: { space: 'failed' } });
    expect(sync.snapshots().map((s) => s.fetchedAt)).toEqual(['2026-11-30T03:00:00Z']);
  });
  it('a framed body cut short is not used: failed, the last good snapshot stays, and it counts as not updating', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"a"');
    expect(await sync.refresh(['space'])).toMatchObject({ changed: true, notUpdating: false, outcomes: { space: 'new' } });
    const whole = encodeSnapshot(toRawSnapshot(snap('space', '2026-11-30T04:00:00Z')));
    srv.answer.space = () => new Response(whole.slice(0, -1), { status: 200, headers: { ETag: '"b"', 'Content-Type': SNAPSHOT_CONTENT_TYPE } });
    expect(await sync.refresh(['space'])).toMatchObject({ changed: false, notUpdating: true, outcomes: { space: 'failed' } });
    expect(sync.snapshots().map((s) => s.fetchedAt)).toEqual(['2026-11-30T03:00:00Z']);
  });
  it('still accepts the legacy JSON format, whatever the content type says', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    const s = snap('space', '2026-11-30T03:00:00Z');
    srv.answer.space = srv.legacy(s, '"a"');
    expect(await sync.refresh(['space'])).toMatchObject({ changed: true, notUpdating: false, outcomes: { space: 'new' } });
    srv.answer.space = () => new Response(encodeSnapshot(toRawSnapshot(snap('space', '2026-11-30T04:00:00Z'))), { status: 200, headers: { ETag: '"b"', 'Content-Type': 'application/json' } });
    expect((await sync.refresh(['space'])).outcomes.space).toBe('new');
    expect(sync.snapshots()).toEqual([snap('space', '2026-11-30T04:00:00Z')]);
  });
});

describe('a section the server does not have (404)', () => {
  it('is dropped, never filled in, and only counts as a change if one was held', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"s"');
    srv.answer.clim1 = () => new Response('{"error":"not found"}', { status: 404 });
    const r = await sync.refresh(['space', 'clim1']);
    expect(r.outcomes).toEqual({ space: 'new', clim1: 'missing' });
    expect(sync.snapshots().map((s) => s.section)).toEqual(['space']);
    srv.answer.space = () => new Response(null, { status: 404 });
    const gone = await sync.refresh(['space']);
    expect(gone.changed).toBe(true);
    expect(nextStep(true, gone, sync.snapshots().length)).toBe('unavailable');
  });

  it('the real builder discloses the missing section and adds no climatology for it', () => {
    const bundles = new URL('../../../../data/bundles/', import.meta.url);
    const sites: SiteCatalog = captureCatalog();
    const kp = JSON.parse(readFileSync(new URL('kp-history.json', bundles), 'utf8')) as KpHistoryFile;
    const bundle = buildLive([captureSnapshot('space'), captureSnapshot('sky'), captureSnapshot('ens')], sites, kp, '2026-11-30T03:10:00Z');
    expect(bundle.mode).toBe('live');
    expect(validateBundle(bundle)).toMatchObject({ ok: true });
    expect(bundle.disclosure.join('\n')).toMatch(/Sky climatology[^:]*: no snapshot from the server/);
    expect(bundle.sites.flatMap((s) => s.sky.scenarios).filter((s) => s.kind === 'climatology')).toEqual([]);
    expect(bundle.provenance.some((p) => p.id === 'clim-sky')).toBe(false);
  }, 20_000);
});

describe('offline fallback and "can\'t update"', () => {
  it('a failed network keeps the last good snapshots and reports not updating, without a rebuild', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"s"');
    srv.answer.sky = srv.serve(snap('sky', '2026-11-30T03:00:00Z'), '"k"');
    await sync.refresh(['space', 'sky']);
    delete srv.answer.space;
    delete srv.answer.sky; // fetch now rejects, as it does offline without a service worker
    const r = await sync.refresh(['space', 'sky']);
    expect(r).toMatchObject({ changed: false, notUpdating: true, outcomes: { space: 'failed', sky: 'failed' } });
    expect(nextStep(true, r, sync.snapshots().length)).toBe('unchanged');
    expect(sync.snapshots().map((s) => s.entries[0]!.retrievedAt)).toEqual(['2026-11-30T03:00:00Z', '2026-11-30T03:00:00Z']);
  });
  it("uses the service worker's cached copy on a cold start, marked not updating", async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"s"', { [FALLBACK_HEADER]: '1' });
    const r = await sync.refresh(['space']);
    expect(r).toMatchObject({ changed: true, notUpdating: true, outcomes: { space: 'new' } });
    expect(nextStep(false, r, 1)).toBe('build');
  });
  it('a 5xx from the server (no service worker) means not updating, and it lasts until that section answers', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"s"');
    srv.answer.sky = srv.serve(snap('sky', '2026-11-30T03:00:00Z'), '"k"');
    expect((await sync.refresh(['space', 'sky'])).notUpdating).toBe(false);
    srv.answer.space = () => new Response('{"error":"unavailable"}', { status: 503 });
    expect(await sync.refresh(['space'])).toMatchObject({ changed: false, notUpdating: true, outcomes: { space: 'failed' } });
    // A later attempt that only asks for sky does not hide that space is still failing.
    expect((await sync.refresh(['sky'])).notUpdating).toBe(true);
    srv.answer.space = () => new Response(null, { status: 304 });
    expect((await sync.refresh(['space'])).notUpdating).toBe(false);
  });
  it('one live section failing is enough; a failing climatology or a 404 is not', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"s"');
    // sky: no answer at all (network error)
    expect((await sync.refresh(['space', 'sky'])).notUpdating).toBe(true);
    srv.answer.sky = () => new Response(null, { status: 404 });
    srv.answer.clim1 = () => new Response(null, { status: 500 });
    expect((await sync.refresh(['sky', 'clim1'])).notUpdating).toBe(false);
  });
  it('every sky and ens shard is a live input: one shard failing is enough; a failing climatology shard is not', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.sky = srv.serve(snap('sky', '2026-11-30T03:00:00Z'), '"k"');
    srv.answer.ens2 = srv.serve(snap('ens2', '2026-11-30T03:00:00Z'), '"e2"');
    srv.answer.clim1b = () => new Response(null, { status: 500 });
    expect((await sync.refresh(['sky', 'ens2', 'clim1b'])).notUpdating).toBe(false);
    srv.answer.ens2 = () => new Response(null, { status: 503 });
    const r = await sync.refresh(['sky', 'ens2']);
    expect(r).toMatchObject({ notUpdating: true, outcomes: { sky: 'same', ens2: 'failed' } });
    expect(sync.snapshots().map((s) => s.section).sort()).toEqual(['ens2', 'sky']); // the last good ens2 is kept, never replaced by sky's
  });
  it('the ensemble is a live input too: it failing alone means not updating', async () => {
    const srv = fakeServer();
    const sync = new LiveSync(srv.fetchFn);
    srv.answer.space = srv.serve(snap('space', '2026-11-30T03:00:00Z'), '"s"');
    srv.answer.sky = srv.serve(snap('sky', '2026-11-30T03:00:00Z'), '"k"');
    srv.answer.ens = () => new Response('{"error":"unavailable"}', { status: 503 });
    expect(await sync.refresh(['space', 'sky', 'ens'])).toMatchObject({ notUpdating: true, outcomes: { space: 'new', sky: 'new', ens: 'failed' } });
    srv.answer.ens = srv.serve(snap('ens', '2026-11-30T03:00:00Z'), '"e"');
    expect((await sync.refresh(['ens'])).notUpdating).toBe(false);
  });
});

describe('road drive times: off by default, only a ~5 km grid point leaves the device', () => {
  it('is off by default and only an explicit true switches it on', () => {
    expect(DEFAULT_PREFS.roadDriveTimes).toBe(false);
    expect(parsePrefs({}).roadDriveTimes).toBe(false);
    expect(parsePrefs({ roadDriveTimes: 'true' }).roadDriveTimes).toBe(false);
    expect(parsePrefs({ roadDriveTimes: true }).roadDriveTimes).toBe(true);
    expect(toTripPrefs({ ...DEFAULT_PREFS, origin: { lat: 43.65, lon: -79.38 }, roadDriveTimes: true })).not.toHaveProperty('roadDriveTimes');
  });
  it('rounds to the nearest 0.05° grid point the server accepts', () => {
    expect(driveCell({ lat: 43.65, lon: -79.38 })).toBe('43.65,-79.40');
    expect(driveCell({ lat: 43.6532, lon: -79.3832 })).toBe('43.65,-79.40');
    expect(driveCell({ lat: 46.49, lon: -80.99 })).toBe('46.50,-81.00');
    expect(driveCell({ lat: 0.01, lon: -0.01 })).toBe('0.00,0.00');
    for (const v of driveCell({ lat: 44.123, lon: -78.987 }).split(',').map(Number)) {
      expect(Math.abs(v / 0.05 - Math.round(v / 0.05))).toBeLessThan(1e-9);
    }
  });
  it('validates answers and caches them per cell on the device', () => {
    const cell = '43.65,-79.40';
    const ok = { cell, computedAt: '2026-11-30T03:00:00Z', provider: 'openrouteservice', minutes: { 'on-0001': 95, 'on-0002': null } };
    expect(parseDriveTimes(ok, cell)).toEqual({ cell, computedAt: ok.computedAt, minutes: ok.minutes, attribution: null });
    expect(parseDriveTimes({ ...ok, cell: '43.70,-79.40' }, cell)).toBeNull();
    expect(parseDriveTimes({ ...ok, minutes: { x: -5 } }, cell)).toBeNull();
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveDriveTimes(parseDriveTimes(ok, cell)!, store);
    const ids = ['on-0001', 'on-0002'];
    const t = Date.parse(ok.computedAt);
    expect(cachedDriveTimes(cell, ids, t + 60_000, store)?.minutes['on-0001']).toBe(95);
    expect(cachedDriveTimes('43.70,-79.40', ids, t, store)).toBeNull();
  });
  it('a cached answer expires 30 days after computedAt and is deleted', () => {
    const cell = '43.65,-79.40';
    const dt: DriveTimes = { cell, computedAt: '2026-11-01T00:00:00Z', attribution: null, minutes: { a: 10 } };
    const t = Date.parse(dt.computedAt);
    expect(usableDriveTimes(dt, ['a'], t + DRIVE_MAX_AGE_MS - 1)).toBe(true);
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveDriveTimes(dt, store);
    expect(cachedDriveTimes(cell, ['a'], t + DRIVE_MAX_AGE_MS, store)).toBeNull();
    expect(mem.get('aurora.drive.v1')).not.toContain(cell);
  });
  it('an answer for another site list is not used, and is deleted from the device', () => {
    const cell = '43.65,-79.40';
    const dt: DriveTimes = { cell, computedAt: '2026-11-30T00:00:00Z', attribution: null, minutes: { a: 10, b: null } };
    const t = Date.parse(dt.computedAt);
    expect(usableDriveTimes(dt, ['a', 'b'], t)).toBe(true);
    expect(usableDriveTimes(dt, ['a'], t)).toBe(false); // the answer has an id the app no longer has
    expect(usableDriveTimes(dt, ['a', 'b', 'c'], t)).toBe(false); // a new site has no routed time
    expect(usableDriveTimes(dt, ['a', 'c'], t)).toBe(false);
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveDriveTimes(dt, store);
    expect(cachedDriveTimes(cell, ['a', 'c'], t, store)).toBeNull();
    expect(mem.get('aurora.drive.v1')).not.toContain(cell);
  });
  describe('request', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it('sends the cell in a JSON POST body, never in the URL', async () => {
      const seen: { url: string; init: RequestInit | undefined }[] = [];
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { seen.push({ url, init }); return new Response('{}'); });
      await requestDriveTimes('43.65,-79.40', new AbortController().signal);
      expect(seen[0]!.url).toBe('/v1/drive-times');
      expect(seen[0]!.init?.method).toBe('POST');
      expect(new Headers(seen[0]!.init?.headers).get('content-type')).toBe('application/json');
      expect(JSON.parse(String(seen[0]!.init?.body))).toEqual({ cell: '43.65,-79.40' });
    });
  });
});

it('the fixture matches the capture it claims to be', () => {
  expect(newestRetrievedAt(CAPTURE_SECTIONS.map((s) => captureSnapshot(s)))).toBe(CAPTURE_NEWEST);
  expect(CAPTURE_SECTIONS.map((s) => captureSnapshot(s).entries.length)).toEqual([5, 4, 2, 1, 1, 1]); // every key the Worker requests and the builder reads, once
});

describe('routed drive minutes reach the engine (opt-in answer only)', () => {
  const origin = { lat: 43.65, lon: -79.38 };
  const recorded = JSON.parse(readFileSync(new URL('../../../../data/bundles/recorded-20261130T0300Z.json', import.meta.url), 'utf8')) as Bundle;
  const [a, b] = recorded.sites as [Bundle['sites'][number], Bundle['sites'][number]];
  const times = (computedAt: string, m: number | null): DriveTimes => ({ cell: '43.65,-79.40', computedAt, attribution: null, minutes: { [a.id]: m } });

  it('gives a routing estimate for sites with a value, and null (straight-line) otherwise', () => {
    const drive = routedDrive(times('2026-11-30T03:00:00Z', 93), origin);
    expect(drive(a)).toEqual({ minutes: 93, method: 'routing', label: '≈1 h 35 min by road (openrouteservice)', distanceKm: Math.round(haversineKm(origin, a) * 10) / 10 });
    expect(drive(b)).toBeNull(); // not in the answer
    expect(routedDrive(times('2026-11-30T03:00:00Z', null), origin)(a)).toBeNull(); // no road found
  });

  it('the evaluation uses them, and a new answer is not served from the cache of an older one', () => {
    const trip = toTripPrefs({ ...DEFAULT_PREFS, origin, maxDriveMin: 480 })!;
    const extras = (t: DriveTimes) => ({ key: `road:${t.cell}@${t.computedAt}`, opts: { drive: routedDrive(t, origin) } });
    const driveOf = (r: ReturnType<typeof evaluateMemo>, id: string) => [...r.ranked, ...r.outOfRange].find((x) => x.siteId === id)!.drive;
    expect(driveOf(evaluateMemo(recorded, trip), a.id).method).toBe('straight-line');
    const first = evaluateMemo(recorded, trip, undefined, extras(times('2026-11-30T03:00:00Z', 61)));
    expect(driveOf(first, a.id)).toMatchObject({ method: 'routing', minutes: 61 });
    expect(driveOf(first, b.id).method).toBe('straight-line');
    const second = evaluateMemo(recorded, trip, undefined, extras(times('2026-12-01T03:00:00Z', 200)));
    expect(driveOf(second, a.id)).toMatchObject({ method: 'routing', minutes: 200 });
  });
});

describe('live status line wording', () => {
  it('says Live when fresh, Offline only when the browser has no network, otherwise neutral', () => {
    expect(liveLine(false, true, '1:50 AM')).toBe('Live · data from 1:50 AM');
    expect(liveLine(true, false, '1:50 AM')).toBe('Offline — data from 1:50 AM');
    expect(liveLine(true, true, '1:50 AM')).toBe("Can't update · data from 1:50 AM");
  });
});

describe('"data from" shows the stalest live input, not the freshest', () => {
  it('takes the oldest live space/sky retrievedAt; climatology and static data are left out', () => {
    const recorded = JSON.parse(readFileSync(new URL('../../../../data/bundles/recorded-20261130T0300Z.json', import.meta.url), 'utf8')) as Bundle;
    const prov = (id: string, component: Bundle['provenance'][number]['component'], origin: Bundle['provenance'][number]['origin'], retrievedAt: string | null) =>
      ({ ...recorded.provenance[0]!, id, component, origin, retrievedAt });
    const b: Bundle = { ...recorded, mode: 'live', provenance: [
      prov('sky', 'sky', 'live', '2026-11-30T03:30:00Z'),
      prov('act', 'activity', 'live', '2026-11-30T03:00:00Z'),
      prov('clim-sky', 'climatology', 'observed', '2026-11-29T01:00:00Z'),
      prov('clim-live', 'climatology', 'live', '2026-11-28T01:00:00Z'),
      prov('sites', 'site', 'recorded', '2026-11-27T00:00:00Z'),
      prov('none', 'nowcast', 'live', null),
    ] };
    expect(liveDataFrom(b)).toBe('2026-11-30T03:00:00Z');
    expect(liveDataFrom({ ...b, provenance: [] })).toBeNull();
  });
  it('on a real live build: the oldest space/sky response, while the engine clock uses the newest', () => {
    const bundles = new URL('../../../../data/bundles/', import.meta.url);
    const sites: SiteCatalog = captureCatalog();
    const kp = JSON.parse(readFileSync(new URL('kp-history.json', bundles), 'utf8')) as KpHistoryFile;
    const snaps = CAPTURE_SECTIONS.map((s) => captureSnapshot(s));
    const bundle = buildLive(snaps, sites, kp, '2026-11-30T03:10:00Z');
    expect(liveDataFrom(bundle)).toBe('2026-11-30T03:00:48Z');
    expect(newestRetrievedAt(snaps)).toBe('2026-11-30T03:01:26Z'); // ERA5 climatology, deliberately not shown
  }, 30_000);
});

it('each built bundle gets its own evaluation, even with the same bundleId and issuedAt', () => {
  const recorded = JSON.parse(readFileSync(new URL('../../../../data/bundles/recorded-20261130T0300Z.json', import.meta.url), 'utf8')) as Bundle;
  const trip = toTripPrefs({ ...DEFAULT_PREFS, origin: { lat: 43.65, lon: -79.38 }, maxDriveMin: 480 })!;
  const rebuilt: Bundle = { ...recorded, sites: recorded.sites.slice(0, 1) }; // same id and issuedAt, different content
  const count = (r: ReturnType<typeof evaluateMemo>) => r.ranked.length + r.outOfRange.length;
  expect(count(evaluateMemo(recorded, trip))).toBe(recorded.sites.length);
  expect(count(evaluateMemo(rebuilt, trip))).toBe(1);
});
