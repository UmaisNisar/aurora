import { describe, expect, it } from 'vitest';
import { ALL_SECTION_IDS, sectionIdsFor, sectionInfo, type SectionId, type Snapshot, type SnapshotEntry } from '../../../packages/bundle/src/snapshot.ts';
import { OM_COST_PER_POINT, sectionRequests } from '../../../packages/bundle/src/requests.ts';
import { SNAPSHOT_MAGIC, encodeSnapshot, readFrame, type RawSnapshotEntry } from '../../../packages/bundle/src/snapshot-codec.ts';
import { MAX_BODY_BYTES, readCapped, readCappedBytes } from './fetcher.ts';
import { CRONS, ENSEMBLE_KEY, ENSEMBLE_META_KEY, OM_DAILY_BUDGET, OM_MINUTE_MAX, assembleEntries, bootstrapTick, buildMeta, ensembleNeeded, runScheduled, sectionsDue } from './scheduled.ts';
import { FakeKv, META_BODY, POINTS, SECTIONS, allOk, fakeRequests, makeDeps, ok, type Route } from './test-helpers.ts';
import { sitesHash, type SnapMeta } from './types.ts';

const ALL = new Set<SectionId>(SECTIONS);
const at = (iso: string) => new Date(iso);
const entry = (key: string, body: string): SnapshotEntry => ({ key, url: 'u', requestBody: null, status: 200, retrievedAt: '2026-11-30T00:00:00Z', headers: {}, body });
const rawEntry = (key: string, body: string): RawSnapshotEntry => ({ ...entry(key, ''), body: new TextEncoder().encode(body) });
/** The stored framed value's entry for `key` (the stored value must be framed). */
const storedBody = (kv: FakeKv, s: SectionId, key: string) => readFrame(kv.bytes(`snap:${s}`)!, s)!.entries.find((e) => e.key === key);
const isFramed = (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, SNAPSHOT_MAGIC.length)) === SNAPSHOT_MAGIC;
/** Bytes no UTF-8 decode/encode round trip preserves: invalid sequences, a lone CR, CRLF, a truncated 3-byte char. */
const ODD = (n: number) => new Uint8Array([n, 0xff, 0xfe, 0x0d, 0x41, 0x0d, 0x0a, 0xe2, 0x82]);
const okBytes = (b: Uint8Array) => () => new Response(b.slice(), { status: 200 });
const meta = (kv: FakeKv, s: SectionId) => kv.data.get(`snap:${s}`)!.metadata as SnapMeta;
const GFS_META = 'om-meta-ncep_gfs013';
const ENS_META_URL = 'https://om.test/meta/ens';
const ENS_URL = 'https://om.test/ensemble';
const find = (s: Snapshot, key: string) => s.entries.find((e) => e.key === key);
const cost = (kv: FakeKv, day = '2026-11-30') => kv.data.get(`om:cost:${day}`)?.value as string | undefined;
/** One cron run at `iso`, with the clock reading the same time. */
const run = (kv: FakeKv, routes: Record<string, Route>, iso: string) => runScheduled(kv, makeDeps(routes, at(iso)).deps, at(iso));
/** Fills an empty KV on the regular schedule: clim1 03:55, clim2 04:55, space 05:00, sky 05:05, ens 05:25, clim3 05:55. */
const fill = async (kv: FakeKv, routes: Record<string, Route>) => {
  for (const t of ['03:55', '04:55', '05:00', '05:05', '05:25', '05:55']) await run(kv, routes, `2026-11-30T${t}:00Z`);
};
/** Every stored section value's bytes, to tell which sections a run rewrote. */
const snapBytes = (kv: FakeKv) => new Map(SECTIONS.map((s) => [s, kv.bytes(`snap:${s}`)]));
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) => (a === null || b === null ? a === b : a.length === b.length && a.every((x, i) => x === b[i]));
const changed = (kv: FakeKv, before: ReturnType<typeof snapBytes>) => SECTIONS.filter((s) => !sameBytes(before.get(s)!, kv.bytes(`snap:${s}`)));

describe('sectionsDue', () => {
  const sched = (iso: string) => sectionsDue(at(iso), ALL, SECTIONS).scheduled;
  it('runs one section per invocation: space every 10 min, sky at :05, ens at :25, clim1/2/3 at 03:55, 04:55 and 05:55 UTC', () => {
    expect(sched('2026-11-30T05:00:00Z')).toEqual(['space']);
    expect(sched('2026-11-30T05:10:00Z')).toEqual(['space']);
    expect(sched('2026-11-30T03:30:00Z')).toEqual(['space']);
    expect(sched('2026-11-30T05:05:00Z')).toEqual(['sky']);
    expect(sched('2026-11-30T03:05:00Z')).toEqual(['sky']);
    expect(sched('2026-11-30T05:25:00Z')).toEqual(['ens']);
    expect(sched('2026-11-30T23:25:00Z')).toEqual(['ens']);
    expect(sched('2026-11-30T03:55:00Z')).toEqual(['clim1']);
    expect(sched('2026-11-30T04:55:00Z')).toEqual(['clim2']);
    expect(sched('2026-11-30T05:55:00Z')).toEqual(['clim3']);
    expect(sched('2026-11-30T06:55:00Z')).toEqual([]);
    expect(sched('2026-11-30T02:55:00Z')).toEqual([]);
    expect(sched('2026-11-30T05:15:00Z')).toEqual([]); // sky2: not in a one-shard catalog
    expect(sched('2026-11-30T03:45:00Z')).toEqual([]); // one shard needs only the last idle slot
    // 62 sites: shard 1 at :45, shard 2 at :55. 93 sites: no idle slot, so ERA5 replaces space at :10/:20/:30.
    const at3 = (n: number, m: string) => sectionsDue(at(`2026-11-30T03:${m}:00Z`), new Set(), sectionIdsFor(n));
    expect(['45', '55'].map((m) => at3(62, m))).toEqual([{ scheduled: ['clim1'], bootstrap: [] }, { scheduled: ['clim1b'], bootstrap: [] }]);
    expect(['00', '10', '20', '30', '40'].map((m) => at3(93, m).scheduled)).toEqual([['space'], ['clim1'], ['clim1b'], ['clim1c'], ['space']]);
    expect(sectionsDue(at('2026-11-30T05:00:00Z'), ALL, SECTIONS).bootstrap).toEqual([]);
  });

  it('agrees with CRONS minute by minute: at most one section when one cron fires, never two, and every section of every catalog size daily', () => {
    const field = (f: string, v: number) => f === '*' || (f.startsWith('*/') ? v % Number(f.slice(2)) === 0 : f.split(',').map(Number).includes(v));
    const fires = (cron: string, d: Date) => {
      const [m, h] = cron.split(' ') as [string, string];
      return field(m, d.getUTCMinutes()) && field(h, d.getUTCHours());
    };
    for (const active of [SECTIONS, sectionIdsFor(62), sectionIdsFor(93)]) {
      const seen = new Set<SectionId>();
      for (let t = Date.parse('2026-11-30T00:00:00Z'); t < Date.parse('2026-12-01T00:00:00Z'); t += 60_000) {
        const d = new Date(t);
        const firing = Object.values(CRONS).filter((c) => fires(c, d)).length;
        const due = sectionsDue(d, new Set(active), active).scheduled;
        expect(firing <= 1 && due.length <= firing, d.toISOString()).toBe(true);
        for (const s of due) seen.add(s);
      }
      expect([...seen].sort()).toEqual([...active].sort());
    }
    expect(sectionIdsFor(93)).toEqual(ALL_SECTION_IDS);
  });

  it('bootstraps absent sections only in idle cloud slots (at one shard :15, :35, :45 and :55), never on a space tick', () => {
    expect(sectionsDue(at('2026-11-30T05:00:00Z'), new Set(), SECTIONS)).toEqual({ scheduled: ['space'], bootstrap: [] });
    for (const m of ['15', '35', '45', '55']) expect(sectionsDue(at(`2026-11-30T06:${m}:00Z`), new Set(['space']), SECTIONS)).toEqual({ scheduled: [], bootstrap: ['clim1', 'clim2', 'clim3', 'sky', 'ens'] }); // clim first
    expect(sectionsDue(at('2026-11-30T05:05:00Z'), new Set(), SECTIONS)).toEqual({ scheduled: ['sky'], bootstrap: [] });
    expect(sectionsDue(at('2026-11-30T05:25:00Z'), new Set(), SECTIONS)).toEqual({ scheduled: ['ens'], bootstrap: [] });
    expect(sectionsDue(at('2026-11-30T03:55:00Z'), new Set(), SECTIONS)).toEqual({ scheduled: ['clim1'], bootstrap: [] });
  });
});

describe('runScheduled', () => {
  it('bootstraps one absent section per idle slot, filling an empty KV, and stores only allowlisted headers', async () => {
    const kv = new FakeKv();
    await run(kv, allOk(), '2026-11-30T06:00:00Z'); // space only
    const { deps } = makeDeps(allOk(), at('2026-11-30T06:05:00.123Z'));
    await runScheduled(kv, deps, at('2026-11-30T06:05:00Z')); // sky at its own slot
    await run(kv, allOk(), '2026-11-30T06:15:00Z'); // idle: clim1 bootstrapped
    expect([...kv.data.keys()].sort()).toEqual(['attempt:clim1', 'om:cost:2026-11-30', 'snap:clim1', 'snap:sky', 'snap:space']);
    expect(kv.ops.put).toBe(6); // space; sky and its cost; attempt, cost reserved (already exact, so not rewritten), clim1
    const added: string[][] = [];
    for (const t of ['06:35', '06:45', '06:55', '07:15']) {
      const before = new Set(kv.data.keys());
      await run(kv, allOk(), `2026-11-30T${t}:00Z`);
      added.push([...kv.data.keys()].filter((k) => k.startsWith('snap:') && !before.has(k)));
    }
    expect(added).toEqual([['snap:clim2'], ['snap:clim3'], ['snap:ens'], []]);
    const sky = kv.snapshot('sky')!;
    expect(sky.entries.map((e) => e.key)).toEqual([GFS_META, 'om-forecast']);
    const fc = sky.entries.find((e) => e.key === 'om-forecast')!;
    expect(fc.retrievedAt).toBe('2026-11-30T06:05:00Z');
    expect(fc.headers).toEqual({ 'x-ratelimit-cost': '31', 'content-type': 'application/json' });
    expect(fc.requestBody).toBe('latitude=44.33%2C45.12&longitude=-79.32%2C-78.54');
    expect(kv.snapshot('space')!.entries[0]!.headers).toEqual({ 'last-modified': 'Sun, 30 Nov 2026 04:00:00 GMT', 'content-type': 'text/plain;charset=UTF-8' });
  });

  it('writes only the due sections once everything exists', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk());
    const { deps, calls } = makeDeps(allOk(), at('2026-11-30T05:50:00Z'));
    kv.ops.put = kv.ops.getMeta = 0;
    await runScheduled(kv, deps, at('2026-11-30T05:50:00Z'));
    expect(kv.ops.put).toBe(1);
    expect(kv.ops.getMeta).toBe(1); // a space tick reads only space's head
    expect(calls.map((c) => c.url)).toEqual(['https://swpc.test/kp.json', 'https://gfz.test/ens.json']);
  });

  it('a sky run never fetches, reads back or writes ensemble keys', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    const before = snapBytes(kv);
    kv.streamsRead.length = 0;
    const d = makeDeps(allOk(200), at('2026-11-30T06:05:00Z'));
    await runScheduled(kv, d.deps, at('2026-11-30T06:05:00Z'));
    expect(d.calls.map((c) => c.url)).toEqual(['https://om.test/meta/gfs', 'https://om.test/forecast']);
    expect(changed(kv, before)).toEqual(['sky']);
    expect(kv.snapshot('sky')!.entries.map((e) => e.key)).toEqual([GFS_META, 'om-forecast']);
    expect(kv.streamsRead).toEqual([]);
    // A sky value stored before the split holds ensemble keys: a run that has to read it back keeps none of them.
    const old = [rawEntry(ENSEMBLE_META_KEY, META_BODY(1)), rawEntry(GFS_META, META_BODY(1)), rawEntry('om-forecast', 'old'), rawEntry(ENSEMBLE_KEY, 'old ens')];
    await kv.put('snap:sky', encodeSnapshot({ section: 'sky', fetchedAt: '2026-11-30T05:00:00Z', failures: [], entries: old }), { metadata: { v: 1, p: sitesHash(POINTS) } });
    await run(kv, { ...allOk(300), 'https://om.test/forecast': () => new Response('', { status: 503 }) }, '2026-11-30T07:05:00Z');
    expect(kv.streamsRead).toEqual(['snap:sky']);
    expect(kv.snapshot('sky')!.entries.map((e) => [e.key, e.body])).toEqual([[GFS_META, META_BODY(1)], ['om-forecast', 'old']]);
  });

  it('keeps the previous entry (old retrievedAt) and records a short reason when a fetch fails', async () => {
    const kv = new FakeKv();
    await run(kv, allOk(100), '2026-11-30T05:00:00Z');
    await run(kv, allOk(100), '2026-11-30T05:05:00Z');
    const routes: Record<string, Route> = { ...allOk(200), 'https://om.test/forecast': () => new Response('upstream secret detail', { status: 503 }) };
    delete routes['https://swpc.test/kp.json'];
    await run(kv, routes, '2026-11-30T06:05:00Z'); // sky
    await run(kv, routes, '2026-11-30T06:10:00Z'); // space

    const space = kv.snapshot('space')!;
    expect(space.entries.find((e) => e.key === 'swpc-kp-forecast')!.retrievedAt).toBe('2026-11-30T05:00:00Z');
    expect(space.entries.find((e) => e.key === 'gfz-kp-ensemble')!.retrievedAt).toBe('2026-11-30T06:10:00Z');
    expect(space.failures).toEqual([{ key: 'swpc-kp-forecast', reason: 'network error', at: '2026-11-30T06:10:00Z' }]);

    const sky = kv.snapshot('sky')!;
    expect(sky.entries.find((e) => e.key === 'om-forecast')!.retrievedAt).toBe('2026-11-30T05:05:00Z');
    // The forecast's run metadata stays the one fetched with the old forecast, not the newer run's.
    expect(find(sky, GFS_META)).toMatchObject({ body: META_BODY(100), retrievedAt: '2026-11-30T05:05:00Z' });
    expect(sky.failures).toEqual([{ key: 'om-forecast', reason: 'HTTP 503', at: '2026-11-30T06:05:00Z' }]);
    expect(JSON.stringify(sky)).not.toContain('upstream secret detail');
    expect(meta(kv, 'sky').f).toEqual([['om-forecast', 'HTTP 503']]);
  });

  it('drops a failed key that has no previous entry, and treats an over-cap body as a failure', async () => {
    const kv = new FakeKv();
    const big = () => new Response('x', { status: 200, headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    const { deps } = makeDeps({ ...allOk(), 'https://gfz.test/ens.json': big }, at('2026-11-30T05:00:00Z'));
    await runScheduled(kv, deps, at('2026-11-30T05:00:00Z'));
    const space = kv.snapshot('space')!;
    expect(space.entries.map((e) => e.key)).toEqual(['swpc-kp-forecast']);
    expect(space.failures.map((f) => f.reason)).toEqual(['body over size cap']);
  });

  it('an ens run with no new ECMWF run fetches only the meta, writes nothing and never reads the stored ens value', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    expect(meta(kv, 'ens').r).toBe(100);
    const before = snapBytes(kv);
    const cases: [string, Record<string, Route>][] = [
      ['same run', allOk(100)],
      ['no readable meta', { ...allOk(100), [ENS_META_URL]: ok('<html>') }],
      ['no readable meta', { ...allOk(100), [ENS_META_URL]: () => new Response('', { status: 503 }) }],
    ];
    for (const [why, routes] of cases) {
      kv.ops.put = 0;
      kv.streamsRead.length = 0;
      const d = makeDeps(routes, at('2026-11-30T06:25:00Z'));
      await runScheduled(kv, d.deps, at('2026-11-30T06:25:00Z'));
      expect(d.calls.map((c) => c.url), why).toEqual([ENS_META_URL]);
      expect(kv.ops.put, why).toBe(0);
      expect(kv.streamsRead, why).toEqual([]);
      expect(changed(kv, before), why).toEqual([]);
      expect(JSON.parse(d.logs[0]!)).toMatchObject({ section: 'ens', skipped: why });
    }
  });

  it('an ens run with a new ECMWF run fetches and writes the meta and ensemble together, without reading the old value', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    const before = snapBytes(kv);
    kv.streamsRead.length = 0;
    const d = makeDeps(allOk(200), at('2026-11-30T07:25:00Z'));
    await runScheduled(kv, d.deps, at('2026-11-30T07:25:00Z'));
    expect(d.calls.map((c) => c.url)).toEqual([ENS_META_URL, ENS_URL]);
    const ens = kv.snapshot('ens')!;
    expect(ens.entries.map((e) => [e.key, e.retrievedAt])).toEqual([[ENSEMBLE_META_KEY, '2026-11-30T07:25:00Z'], [ENSEMBLE_KEY, '2026-11-30T07:25:00Z']]);
    expect(find(ens, ENSEMBLE_META_KEY)!.body).toBe(META_BODY(200));
    expect(meta(kv, 'ens').r).toBe(200);
    expect(changed(kv, before)).toEqual(['ens']);
    expect(kv.streamsRead).toEqual([]);
  });

  it('keeps the old meta paired with the old ensemble when the new run cannot be fetched, and retries next hour', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    const down = { ...allOk(200), [ENS_URL]: () => new Response('', { status: 502 }) };
    await run(kv, down, '2026-11-30T06:25:00Z');
    const ens = kv.snapshot('ens')!;
    expect(ens.entries.map((e) => [e.key, e.body, e.retrievedAt])).toEqual([
      [ENSEMBLE_META_KEY, META_BODY(100), '2026-11-30T05:25:00Z'],
      [ENSEMBLE_KEY, '{"key":"om-ensemble"}', '2026-11-30T05:25:00Z'],
    ]);
    expect(ens.failures.map((f) => f.key)).toEqual([ENSEMBLE_KEY]);
    expect(meta(kv, 'ens').r).toBe(100); // still the stored run, so the next run sees run 200 as new

    const retry = makeDeps(allOk(200), at('2026-11-30T07:25:00Z'));
    await runScheduled(kv, retry.deps, at('2026-11-30T07:25:00Z'));
    expect(retry.calls.filter((c) => c.url === ENS_URL)).toHaveLength(1);
    expect(find(kv.snapshot('ens')!, ENSEMBLE_META_KEY)!.body).toBe(META_BODY(200));
  });

  it('decides on the ensemble from the KV metadata alone: an ens value whose metadata names no run is fetched again', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    const m = meta(kv, 'ens');
    await kv.put('snap:ens', kv.bytes('snap:ens')!, { metadata: { ...m, r: undefined } });
    const d = makeDeps(allOk(100), at('2026-11-30T06:25:00Z'));
    await runScheduled(kv, d.deps, at('2026-11-30T06:25:00Z'));
    expect(d.calls.map((c) => c.url)).toEqual([ENS_META_URL, ENS_URL]);
    expect(meta(kv, 'ens').r).toBe(100);
  });

  it('stores no run metadata for data that has never been fetched', async () => {
    const kv = new FakeKv();
    const down = { ...allOk(), [ENS_URL]: () => new Response('', { status: 502 }), 'https://om.test/forecast': () => new Response('', { status: 503 }) };
    await run(kv, down, '2026-11-30T05:05:00Z'); // sky
    await run(kv, down, '2026-11-30T05:25:00Z'); // ens
    expect(kv.snapshot('sky')!.entries).toEqual([]);
    expect(kv.snapshot('ens')!.entries).toEqual([]);
    expect(meta(kv, 'ens').r).toBeUndefined();
  });

  it('skips Open-Meteo requests that would take today past 5,500 and records "budget"', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    await kv.put('om:cost:2026-11-30', '5400');
    await kv.put('om:cost:2026-11-29', '5400'); // yesterday's spend must not count
    const sky = makeDeps(allOk(999), at('2026-11-30T06:05:00Z'));
    await runScheduled(kv, sky.deps, at('2026-11-30T06:05:00Z'));
    expect(sky.calls.some((c) => c.url === 'https://om.test/forecast')).toBe(true); // 5,400 + 31 (this test's fake sky request) fits
    expect(cost(kv)).toBe('5431');
    const ensRun = makeDeps(allOk(999), at('2026-11-30T06:25:00Z'));
    await runScheduled(kv, ensRun.deps, at('2026-11-30T06:25:00Z'));
    expect(ensRun.calls.some((c) => c.url === ENS_URL)).toBe(false); // + 158.1 would not
    const ens = kv.snapshot('ens')!;
    expect(ens.failures.map((f) => [f.key, f.reason])).toEqual([[ENSEMBLE_KEY, 'budget']]);
    expect(find(ens, ENSEMBLE_META_KEY)!.body).toBe(META_BODY(100)); // the new run's meta is not paired with the old ensemble
    expect(cost(kv)).toBe('5431');

    await kv.put('om:cost:2026-11-30', '5490');
    await run(kv, allOk(1234), '2026-11-30T07:05:00Z');
    const skipped = kv.snapshot('sky')!;
    expect(skipped.failures.map((f) => f.reason)).toEqual(['budget']);
    expect(find(skipped, GFS_META)!.body).toBe(META_BODY(999)); // still the forecast's own run
    expect(cost(kv)).toBe('5490');
  });

  it('records Open-Meteo spend in om:cost once per spending run, even if the snapshot write fails', async () => {
    const kv = new FakeKv();
    kv.failPuts.add('snap:sky');
    await run(kv, allOk(), '2026-11-30T06:00:00Z'); // space
    await run(kv, allOk(), '2026-11-30T06:05:00Z'); // the hourly sky run, whose write fails
    expect(kv.data.has('snap:sky')).toBe(false);
    expect(cost(kv)).toBe('31');
    expect(kv.data.get('om:cost:2026-11-30')!.expirationTtl).toBe(2 * 24 * 3600);
    for (const t of ['06:15', '06:35', '06:45']) await run(kv, allOk(), `2026-11-30T${t}:00Z`); // idle: clim1, clim2, clim3
    await run(kv, allOk(), '2026-11-30T06:55:00Z'); // idle: sky bootstrap spends again, fails to write again
    expect(cost(kv)).toBe('155');
    expect(kv.data.has('attempt:sky')).toBe(true);
    await run(kv, allOk(), '2026-11-30T07:15:00Z'); // idle: attempt:sky holds sky back, so ens
    expect(cost(kv)).toBe('313.1');
    const before = kv.ops.put;
    await run(kv, allOk(), '2026-11-30T07:35:00Z'); // idle: attempt:sky still holds sky back, nothing spent or written
    expect(kv.ops.put - before).toBe(0);
    expect(cost(kv)).toBe('313.1');
  });

  it('records the estimated Open-Meteo cost before the calls, so a run killed mid-way still counts', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk(100));
    const before = Number(cost(kv));
    let seenByEnsembleCall: string | undefined;
    const routes = { ...allOk(200), [ENS_URL]: () => ((seenByEnsembleCall = cost(kv)), new Response('{}', { status: 200, headers: { 'x-ratelimit-cost': '150' } })) };
    await run(kv, routes, '2026-11-30T06:25:00Z');
    expect(seenByEnsembleCall).toBe(String(Math.round((before + 158.1) * 10) / 10)); // reserved first
    expect(cost(kv)).toBe(String(Math.round((before + 150) * 10) / 10)); // settled to the actual cost
  });

  it('retries a failing bootstrap only after its attempt key (TTL 1 h) is gone', async () => {
    const kv = new FakeKv();
    let asked = 0;
    const runWith = async (iso: string) => {
      const { deps, logs } = makeDeps(allOk(), at(iso));
      deps.sectionRequests = (section) => {
        if (section === 'clim1') throw new Error('builder failed');
        return fakeRequests(section);
      };
      await runScheduled(kv, deps, at(iso));
      asked += logs.filter((l) => l.includes('"section":"clim1"') && l.includes('section run failed')).length;
    };
    await runWith('2026-11-30T05:15:00Z'); // idle slots bootstrap space first
    await runWith('2026-11-30T05:35:00Z'); // then sky
    await runWith('2026-11-30T05:45:00Z'); // then ens
    await runWith('2026-11-30T05:55:00Z'); // then clim1, which fails
    expect(kv.data.get('attempt:clim1')!.expirationTtl).toBe(3600);
    await runWith('2026-11-30T06:15:00Z'); // clim1 is held back: clim2 instead
    expect(asked).toBe(1);
    expect(kv.data.has('snap:clim2')).toBe(true);
    kv.data.delete('attempt:clim1'); // the TTL has run out
    await runWith('2026-11-30T06:35:00Z');
    expect(asked).toBe(2);
  });

  it('each clim run fetches exactly its own ERA5 year and writes only its own section, never reading the others', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk());
    const days = ['2026-12-01', '2026-12-02'];
    for (const [s, y, hh] of [['clim1', 2023, '03'], ['clim2', 2024, '04'], ['clim3', 2025, '05']] as const) {
      const iso = `${days[0]}T${hh}:55:00Z`;
      const before = snapBytes(kv);
      kv.streamsRead.length = 0;
      const c = makeDeps(allOk(), at(iso));
      await runScheduled(kv, c.deps, at(iso));
      expect(c.calls.map((x) => x.url), s).toEqual([`https://om.test/era5/${y}`]);
      expect(kv.snapshot(s)!.entries.map((e) => [e.key, e.retrievedAt]), s).toEqual([[`om-clim-era5-${y}`, iso]]);
      expect(changed(kv, before), s).toEqual([s]);
      expect(kv.streamsRead, s).toEqual([]);
    }
    // A failed year keeps its old copy with its old retrievedAt and records why; no other year is touched.
    const before = snapBytes(kv);
    await run(kv, { ...allOk(), 'https://om.test/era5/2023': () => new Response('', { status: 503 }) }, `${days[1]}T03:55:00Z`);
    expect(changed(kv, before)).toEqual(['clim1']);
    expect(kv.snapshot('clim1')!.entries.map((e) => e.retrievedAt)).toEqual([`${days[0]}T03:55:00Z`]);
    expect(kv.snapshot('clim1')!.failures).toEqual([{ key: 'om-clim-era5-2023', reason: 'HTTP 503', at: `${days[1]}T03:55:00Z` }]);
  });

  it('keeps metadata within 1024 bytes and accumulates the day cost', async () => {
    const kv = new FakeKv();
    await fill(kv, allOk());
    expect(cost(kv)).toBe(String(31 + 158.1 + 93));
    await run(kv, allOk(), '2026-11-30T06:05:00Z');
    expect(cost(kv)).toBe(String(31 + 158.1 + 93 + 31));

    const s: Snapshot = {
      schema: 1, section: 'space', fetchedAt: '2026-11-30T05:00:00Z',
      entries: Array.from({ length: 8 }, (_, i) => entry(`swpc-some-long-feed-name-${i}`, '')),
      failures: Array.from({ length: 30 }, (_, i) => ({ key: `gfz-key-${i}`, reason: 'r'.repeat(200), at: '2026-11-30T05:00:00Z' })),
    };
    const m = buildMeta(s);
    expect(JSON.stringify(m).length).toBeLessThanOrEqual(1024);
    expect(m.nf).toBe(30);
    expect(m.e).toHaveLength(8);
    expect(m.f[0]![1]).toHaveLength(40);
    const withRun = buildMeta(s, 1_764_460_800);
    expect(JSON.stringify(withRun).length).toBeLessThanOrEqual(1024);
    expect(withRun.r).toBe(1_764_460_800); // trimming drops failures before the run time
  });

  it('logs one line per section run with counts only: no coordinates, URLs or bodies', async () => {
    const kv = new FakeKv();
    const routes = { ...allOk(), 'https://om.test/forecast': () => new Response('detail', { status: 500 }) };
    const { deps, logs } = makeDeps(routes, at('2026-11-30T05:05:00Z'));
    await runScheduled(kv, deps, at('2026-11-30T05:05:00Z')); // sky
    expect(logs).toHaveLength(2); // one for the section run, then one timing line for the whole run
    expect(Object.keys(JSON.parse(logs[1]!) as object)).toEqual(['run', 'wallMs', 'headsMs']);
    const line = JSON.parse(logs.find((l) => l.includes('"sky"'))!) as Record<string, unknown>;
    expect(Object.keys(line)).toEqual(['section', 'wallMs', 'entries', 'bytes', 'failures', 'omCost']);
    expect(line).toMatchObject({ section: 'sky', entries: 0, failures: 1 });
    for (const l of logs) expect(l).not.toMatch(/44\.3|79\.3|45\.1|78\.5|om\.test|detail|key":"om/);
  });

  it('treats a corrupt previous snapshot (legacy or framed) as absent instead of failing the run', async () => {
    const good = encodeSnapshot({ section: 'space', fetchedAt: 'x', failures: [], entries: [rawEntry('swpc-kp-forecast', 'old')] });
    for (const corrupt of ['{not json', good.subarray(0, good.byteLength - 1)]) {
      const kv = new FakeKv();
      await kv.put('snap:space', corrupt, { metadata: { v: 1 } });
      const routes = allOk();
      delete routes['https://swpc.test/kp.json'];
      const { deps, logs } = makeDeps(routes, at('2026-11-30T05:00:00Z'));
      await runScheduled(kv, deps, at('2026-11-30T05:00:00Z'));
      expect(kv.snapshot('space')!.entries.map((e) => e.key)).toEqual(['gfz-kp-ensemble']);
      expect(logs.some((l) => l.includes('error'))).toBe(false);
    }
  });

  it('stores provider bytes exactly; a kept entry keeps its old retrievedAt and identical bytes while others refresh', async () => {
    const kv = new FakeKv();
    await run(kv, { ...allOk(), 'https://swpc.test/kp.json': okBytes(ODD(1)), 'https://gfz.test/ens.json': okBytes(ODD(2)) }, '2026-11-30T05:00:00Z');
    expect(isFramed(kv.bytes('snap:space')!)).toBe(true);
    expect(storedBody(kv, 'space', 'swpc-kp-forecast')!.body).toEqual(ODD(1));
    expect(storedBody(kv, 'space', 'gfz-kp-ensemble')!.body).toEqual(ODD(2));

    const routes: Record<string, Route> = { ...allOk(), 'https://gfz.test/ens.json': okBytes(ODD(3)) };
    delete routes['https://swpc.test/kp.json'];
    await run(kv, routes, '2026-11-30T05:20:00Z');
    expect(storedBody(kv, 'space', 'swpc-kp-forecast')).toMatchObject({ retrievedAt: '2026-11-30T05:00:00Z', body: ODD(1) });
    expect(storedBody(kv, 'space', 'gfz-kp-ensemble')).toMatchObject({ retrievedAt: '2026-11-30T05:20:00Z', body: ODD(3) });
    expect(kv.snapshot('space')!.failures).toEqual([{ key: 'swpc-kp-forecast', reason: 'network error', at: '2026-11-30T05:20:00Z' }]);
  });

  it('rewrites a legacy JSON previous value in the framed format, kept entries keeping their old retrievedAt', async () => {
    const kv = new FakeKv();
    const legacy: Snapshot = {
      schema: 1, section: 'space', fetchedAt: '2026-11-30T04:50:00Z', failures: [],
      entries: [{ ...entry('swpc-kp-forecast', '[["kp","ö"]]\r\n'), retrievedAt: '2026-11-30T04:50:00Z' }, entry('gfz-kp-ensemble', 'old gfz')],
    };
    await kv.put('snap:space', JSON.stringify(legacy), { metadata: { v: 1 } });
    const routes = allOk();
    delete routes['https://swpc.test/kp.json'];
    await run(kv, routes, '2026-11-30T05:00:00Z');
    expect(isFramed(kv.bytes('snap:space')!)).toBe(true);
    expect(storedBody(kv, 'space', 'swpc-kp-forecast')).toMatchObject({ retrievedAt: '2026-11-30T04:50:00Z', body: new TextEncoder().encode(legacy.entries[0]!.body) });
    expect(find(kv.snapshot('space')!, 'gfz-kp-ensemble')).toMatchObject({ retrievedAt: '2026-11-30T05:00:00Z', body: '{"key":"gfz-kp-ensemble"}' });
  });
});

describe('point shards', () => {
  /** A synthetic catalog of n points (never the real one): shards are cut from this order. */
  const catalog = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `on-${String(i + 1).padStart(4, '0')}`, lat: (4400 + i) / 100, lon: (-8000 + i) / 100 }));
  /** The same catalog with shard 2's points moved 0.5° north (a rebuilt catalog). */
  const moved = (n: number) => catalog(n).map((p, i) => (i >= 31 ? { ...p, lat: p.lat + 0.5 } : p));
  const runSharded = async (kv: FakeKv, n: number, routes: Record<string, Route>, iso: string, points = catalog(n)) => {
    const d = makeDeps(routes, at(iso));
    d.deps.points = points;
    d.deps.sections = sectionIdsFor(n);
    await runScheduled(kv, d.deps, at(iso));
    return d;
  };

  it('derives shard ids from the catalog size, keeping the shard-1 ids from before sharding', () => {
    expect(sectionIdsFor(31)).toEqual(['space', 'sky', 'ens', 'clim1', 'clim2', 'clim3']);
    expect(sectionIdsFor(62)).toEqual(['space', 'sky', 'sky2', 'ens', 'ens2', 'clim1', 'clim1b', 'clim2', 'clim2b', 'clim3', 'clim3b']);
    expect(sectionIdsFor(63)).toHaveLength(16);
    expect(() => sectionIdsFor(94)).toThrow(/3/);
    const pts = catalog(62);
    const lats = (s: SectionId) => new URLSearchParams(sectionRequests(s, '2026-11-30T05:00:00Z', pts).find((r) => r.form)!.form!).get('latitude')!.split(',').map(Number);
    expect(lats('sky')).toEqual(pts.slice(0, 31).map((p) => p.lat));
    expect(lats('ens2')).toEqual(pts.slice(31).map((p) => p.lat));
    expect(lats('clim3b')).toEqual(pts.slice(31).map((p) => p.lat));
    expect(() => sectionRequests('sky3', '2026-11-30T05:00:00Z', pts)).toThrow(/1–100 locations/);
  });

  it('per minute: no cron minute schedules more than OM_MINUTE_MAX, even with a bootstrap; per day: under OM_DAILY_BUDGET at 62 and 93 sites', () => {
    const ref = '2026-11-30T00:00:00Z';
    const daily: number[] = [];
    for (const n of [62, 93]) {
      const pts = catalog(n);
      const active = sectionIdsFor(n);
      const costOf = (s: SectionId) => sectionRequests(s, ref, pts).reduce((sum, r) => sum + r.estimatedCost, 0);
      const worstBootstrap = Math.max(...active.map(costOf));
      let day = 0;
      for (let t = Date.parse(ref); t < Date.parse(ref) + 86_400_000; t += 60_000) {
        const d = new Date(t);
        const due = sectionsDue(d, new Set(active), active).scheduled;
        const minute = due.reduce((sum, s) => sum + costOf(s), 0) + (bootstrapTick(d, active) ? worstBootstrap : 0);
        expect(minute, d.toISOString()).toBeLessThanOrEqual(OM_MINUTE_MAX);
        // ens downloads only when a new ECMWF run is published, about 4 times a day: count 4 of its 24 runs.
        day += due.reduce((sum, s) => sum + costOf(s) * (sectionInfo(s).kind === 'ens' ? 4 / 24 : 1), 0);
      }
      expect(worstBootstrap).toBeCloseTo(OM_COST_PER_POINT.ensemble * 31, 5); // ≈ 158.1, the largest single run
      daily.push(Math.round(day * 10) / 10);
    }
    expect(daily).toEqual([3534, 5301]);
    expect(Math.max(...daily)).toBeLessThan(OM_DAILY_BUDGET);
  });

  it('KV writes a day stay well under 1,000 at 62 and 93 sites (typical: one snapshot and one om:cost write per spending run)', () => {
    const writes = (n: number) => {
      const active = sectionIdsFor(n);
      let total = 0;
      for (let t = Date.parse('2026-11-30T00:00:00Z'); t < Date.parse('2026-12-01T00:00:00Z'); t += 60_000) {
        for (const s of sectionsDue(new Date(t), new Set(active), active).scheduled) {
          const runs = sectionInfo(s).kind === 'ens' ? 4 / 24 : 1; // an ens run with no new ECMWF run writes nothing
          total += runs * (s === 'space' ? 1 : 2); // the snapshot, plus om:cost for an Open-Meteo run
        }
      }
      return Math.round(total);
    };
    expect([writes(62), writes(93)]).toEqual([268, 321]);
    // attempt:* keys: at most one per bootstrap tick, while a bootstrap keeps failing all day.
    const ticks = (n: number) => Array.from({ length: 1440 }, (_, i) => bootstrapTick(new Date(Date.parse('2026-11-30T00:00:00Z') + i * 60_000), sectionIdsFor(n))).filter(Boolean).length;
    expect([ticks(31), ticks(62), ticks(93)]).toEqual([93, 42, 135]); // 96, 48 and 144 less the slots ERA5 is due in; the sums below keep the round numbers
    // Worst case (every ens run fetches, every om:cost settle differs, a bootstrap failing all day):
    // 62 sites: snapshots 144 + 27·2 + 24·2 = 246, om:cost 2 × 51·2 = 204, attempts 48; 93 sites: 297 + 306 + 144.
    expect([246 + 204 + 48, 297 + 306 + 144]).toEqual([498, 747]);
  });

  it("refuses a minute's Open-Meteo batch over OM_MINUTE_MAX without calling it", async () => {
    const kv = new FakeKv();
    const d = makeDeps(allOk(), at('2026-11-30T05:05:00Z'));
    d.deps.sectionRequests = (section) => fakeRequests(section).map((r) => (r.form ? { ...r, estimatedCost: OM_MINUTE_MAX + 1 } : r));
    await runScheduled(kv, d.deps, at('2026-11-30T05:05:00Z'));
    expect(d.calls.map((c) => c.url)).toEqual(['https://om.test/meta/gfs']);
    expect(kv.snapshot('sky')!.failures.map((f) => [f.key, f.reason])).toEqual([['om-forecast', 'minute limit']]);
  });

  it('each shard runs in its own minute, fetches and writes only its own section, and reads only its own head', async () => {
    const kv = new FakeKv();
    for (const [m, s, url] of [['05', 'sky', 'https://om.test/forecast'], ['15', 'sky2', 'https://om.test/forecast/2'], ['35', 'ens2', `${ENS_URL}/2`]] as const) {
      kv.ops.getMeta = 0;
      const before = new Map(ALL_SECTION_IDS.map((x) => [x, kv.bytes(`snap:${x}`)]));
      const d = await runSharded(kv, 62, allOk(100), `2026-11-30T06:${m}:00Z`);
      expect(d.calls.map((c) => c.url), s).toContain(url);
      expect(ALL_SECTION_IDS.filter((x) => !sameBytes(before.get(x)!, kv.bytes(`snap:${x}`))), s).toEqual([s]);
      expect(kv.ops.getMeta, s).toBe(1);
    }
    kv.ops.getMeta = kv.ops.get = 0;
    const idle = await runSharded(kv, 62, allOk(), '2026-11-30T03:07:00Z'); // a minute with no slot
    expect([idle.calls, kv.ops.getMeta, kv.ops.get]).toEqual([[], 0, 0]);
  });

  it("refetches a shard whose points changed at its next slot (ens without the same-run skip); unchanged points skip as before", async () => {
    const kv = new FakeKv();
    await runSharded(kv, 62, allOk(100), '2026-11-30T05:35:00Z'); // ens2: run 100 for the old points
    expect(meta(kv, 'ens2').p).toBe(sitesHash(catalog(62).slice(31)));
    const same = await runSharded(kv, 62, allOk(100), '2026-11-30T06:35:00Z');
    expect(same.calls.map((c) => c.url)).toEqual([`${ENS_META_URL}/2`]); // same run, same points: skipped
    const changedPts = await runSharded(kv, 62, allOk(100), '2026-11-30T07:35:00Z', moved(62));
    expect(changedPts.calls.map((c) => c.url)).toEqual([`${ENS_META_URL}/2`, `${ENS_URL}/2`]); // same run, new points: fetched
    expect(meta(kv, 'ens2')).toMatchObject({ r: 100, p: sitesHash(moved(62).slice(31)) });
    expect(find(kv.snapshot('ens2')!, ENSEMBLE_KEY)!.retrievedAt).toBe('2026-11-30T07:35:00Z');
    // Points change again and the download fails: nothing for the old points is kept, and no meta without its data.
    const again = moved(62).map((p, i) => (i >= 31 ? { ...p, lon: p.lon + 0.5 } : p));
    kv.streamsRead.length = 0;
    await runSharded(kv, 62, { ...allOk(100), [`${ENS_URL}/2`]: () => new Response('', { status: 503 }) }, '2026-11-30T08:35:00Z', again);
    expect(kv.snapshot('ens2')!.entries).toEqual([]);
    expect(kv.streamsRead).toEqual([]); // the old value is never read back
    // Shard 1's points did not change: its sections are untouched by all of this.
    expect(kv.data.has('snap:ens')).toBe(false);
  });

  it('a daily clim shard whose points changed is fetched again in the next idle slots (:45, :55), not a day later', async () => {
    const kv = new FakeKv();
    const rewritten = async (iso: string, points: { id: string; lat: number; lon: number }[]) => {
      const before = new Map(sectionIdsFor(62).map((x) => [x, kv.bytes(`snap:${x}`)]));
      await runSharded(kv, 62, allOk(), iso, points);
      return sectionIdsFor(62).filter((x) => x !== 'space' && !sameBytes(before.get(x)!, kv.bytes(`snap:${x}`)));
    };
    /** Every cron minute of hour `h` (space, own slots, idle slots): the sections rewritten, in order. */
    const hour = async (h: string, points = catalog(62)) => {
      const out: SectionId[] = [];
      for (const m of ['00', '05', '15', '25', '35', '45', '55']) out.push(...await rewritten(`2026-11-30T${h}:${m}:00Z`, points));
      return out;
    };
    for (const h of ['06', '07', '08']) await hour(h); // own slots fill sky/ens; two clim shards an hour bootstrap
    expect(sectionIdsFor(62).filter((s) => !kv.data.has(`snap:${s}`))).toEqual([]);
    expect(await hour('09')).toEqual(['sky', 'sky2']); // unchanged: only the hourly sky runs (ens: same run)
    for (const k of [...kv.data.keys()].filter((x) => x.startsWith('attempt:'))) kv.data.delete(k); // their 1-h TTLs have run out
    expect(await hour('10', moved(62))).toEqual(['sky', 'sky2', 'ens2', 'clim1b', 'clim2b']); // ens2 at its own slot, despite the same run
    expect(await hour('11', moved(62))).toEqual(['sky', 'sky2', 'clim3b']);
    expect(meta(kv, 'clim1b').p).toBe(sitesHash(moved(62).slice(31)));
    expect(meta(kv, 'clim1').p).toBe(sitesHash(catalog(62).slice(0, 31)));
  });

  it('no invocation runs two sections in any minute of a day at 31 or 62 sites, even with every section absent; 93 sites fall back to space ticks', () => {
    const twice = (n: number, present: (a: SectionId[]) => Set<SectionId>) => {
      const active = sectionIdsFor(n);
      const out: string[] = [];
      for (let t = Date.parse('2026-11-30T00:00:00Z'); t < Date.parse('2026-12-01T00:00:00Z'); t += 60_000) {
        const d = sectionsDue(new Date(t), present(active), active);
        if (d.scheduled.length + Math.min(1, d.bootstrap.length) > 1) out.push(new Date(t).toISOString().slice(11, 16));
      }
      return out;
    };
    for (const n of [31, 62]) {
      expect(twice(n, () => new Set()), `${n} sites, nothing stored`).toEqual([]);
      expect(twice(n, (a) => new Set(a)), `${n} sites, all stored`).toEqual([]);
    }
    // 93 sites: every cloud slot is in use, so the space tick bootstraps too (> 10 ms of CPU: the price of 93 sites).
    expect(twice(93, () => new Set())).toHaveLength(135); // 144 space ticks less the 9 ERA5 takes
    expect(twice(93, (a) => new Set(a))).toEqual([]);
  });

  it('fills all 11 sections of a 62-site catalog within 3 h of a deploy, whatever the minute', () => {
    const active = sectionIdsFor(62);
    let worst = 0;
    for (let start = 0; start < 60; start++) {
      const present = new Set<SectionId>();
      let t = Date.parse('2026-11-30T12:00:00Z') + start * 60_000; // away from the 03–05 UTC clim slots
      const t0 = t;
      while (present.size < active.length) {
        const d = sectionsDue(new Date(t), present, active);
        for (const s of [...d.scheduled, ...d.bootstrap.slice(0, 1)]) present.add(s);
        t += 60_000;
      }
      worst = Math.max(worst, (t - t0) / 60_000);
    }
    expect(worst).toBe(180); // six clim shards, two idle slots an hour
  });

  it('keeps the "only a new ECMWF run" rule and its run metadata per ens shard', async () => {
    const kv = new FakeKv();
    await runSharded(kv, 62, allOk(100), '2026-11-30T05:25:00Z'); // ens: run 100
    await runSharded(kv, 62, allOk(100), '2026-11-30T05:35:00Z'); // ens2: run 100
    const ensBefore = kv.bytes('snap:ens');
    // Run 200 is published; ens2's download of it fails, so ens2 keeps run 100's meta paired with run 100's ensemble.
    const down = await runSharded(kv, 62, { ...allOk(200), [`${ENS_URL}/2`]: () => new Response('', { status: 503 }) }, '2026-11-30T06:35:00Z');
    expect(down.calls.map((c) => c.url)).toEqual([`${ENS_META_URL}/2`, `${ENS_URL}/2`]);
    expect(find(kv.snapshot('ens2')!, ENSEMBLE_META_KEY)!.body).toBe(META_BODY(100));
    expect(meta(kv, 'ens2').r).toBe(100);
    expect(sameBytes(kv.bytes('snap:ens'), ensBefore)).toBe(true);
    // ens (shard 1) decides from its own stored run only: it downloads run 200 although ens2 has not got it.
    const one = await runSharded(kv, 62, allOk(200), '2026-11-30T07:25:00Z');
    expect(one.calls.map((c) => c.url)).toEqual([ENS_META_URL, ENS_URL]);
    expect(meta(kv, 'ens').r).toBe(200);
    // With its own run already stored, a shard downloads nothing.
    const same = await runSharded(kv, 62, allOk(200), '2026-11-30T08:25:00Z');
    expect(same.calls.map((c) => c.url)).toEqual([ENS_META_URL]);
  });
});

describe('assembleEntries', () => {
  const fc = (t: string) => ({ ...entry('om-forecast', '{}'), retrievedAt: t });
  const gfs = (t: string) => ({ ...entry(GFS_META, ''), retrievedAt: t });
  const keys = ['swpc-x', GFS_META, 'om-forecast'];
  const prev = [entry('swpc-x', 'old'), gfs('old'), fc('old')];

  it('keeps plain keys fresh-else-previous, and fresh metadata with fresh data', () => {
    const fresh = new Map([[GFS_META, gfs('new')], ['om-forecast', fc('new')]]);
    expect(assembleEntries(keys, fresh, prev).map((e) => [e.key, e.retrievedAt])).toEqual([['swpc-x', '2026-11-30T00:00:00Z'], [GFS_META, 'new'], ['om-forecast', 'new']]);
  });
  it('keeps the previous metadata when the data was not refreshed, or none if there was none', () => {
    const fresh = new Map([[GFS_META, gfs('new')]]);
    expect(assembleEntries(keys, fresh, prev).map((e) => e.retrievedAt).slice(1)).toEqual(['old', 'old']);
    expect(assembleEntries(keys, fresh, [fc('old')]).map((e) => e.key)).toEqual(['om-forecast']);
    expect(assembleEntries(keys, fresh, []).map((e) => e.key)).toEqual([]);
  });
  it('never pairs fresh data with an older run of metadata', () => {
    const fresh = new Map([['om-forecast', fc('new')]]);
    expect(assembleEntries(keys, fresh, prev).map((e) => e.key)).toEqual(['swpc-x', 'om-forecast']);
  });

  it('keeps the SWPC 3-day text with the Kp forecast it labels', () => {
    const kp = (t: string) => ({ ...entry('swpc-kp-forecast', ''), retrievedAt: t });
    const day3 = (t: string) => ({ ...entry('swpc-3day', ''), retrievedAt: t });
    const k = ['swpc-kp-forecast', 'swpc-3day'];
    const old = [kp('old'), day3('old')];
    const stamps = (fresh: [string, SnapshotEntry][]) => assembleEntries(k, new Map(fresh), old).map((e) => `${e.key}@${e.retrievedAt}`);
    expect(stamps([['swpc-3day', day3('new')]])).toEqual(['swpc-kp-forecast@old', 'swpc-3day@old']); // Kp kept → 3-day kept
    expect(stamps([['swpc-kp-forecast', kp('new')]])).toEqual(['swpc-kp-forecast@new']); // 3-day failed → none
    expect(stamps([['swpc-kp-forecast', kp('new')], ['swpc-3day', day3('new')]])).toEqual(['swpc-kp-forecast@new', 'swpc-3day@new']);
  });

  it('applies the SWPC pairing in a cron run', async () => {
    const kv = new FakeKv();
    const space = [...fakeRequests('space'), { key: 'swpc-3day', url: 'https://swpc.test/3day.txt', estimatedCost: 0 }];
    const runAt = async (iso: string, routes: Record<string, Route>) => {
      const { deps } = makeDeps(routes, at(iso));
      deps.sectionRequests = (s) => (s === 'space' ? space : fakeRequests(s));
      await runScheduled(kv, deps, at(iso));
    };
    await runAt('2026-11-30T05:00:00Z', { ...allOk(), 'https://swpc.test/3day.txt': ok('old text') });
    const down: Record<string, Route> = { ...allOk(), 'https://swpc.test/3day.txt': ok('new text') };
    delete down['https://swpc.test/kp.json'];
    await runAt('2026-11-30T05:20:00Z', down);
    expect(find(kv.snapshot('space')!, 'swpc-3day')).toMatchObject({ body: 'old text', retrievedAt: '2026-11-30T05:00:00Z' });
  });
});

describe('ensembleNeeded', () => {
  const m = (init: number) => rawEntry(ENSEMBLE_META_KEY, META_BODY(init));
  it('is true with no stored ens value, or when the run init time differs from the stored one', () => {
    expect(ensembleNeeded(m(1), 1, false)).toBe(true);
    expect(ensembleNeeded(null, undefined, false)).toBe(true);
    expect(ensembleNeeded(m(2), 1, true)).toBe(true);
    expect(ensembleNeeded(m(2), undefined, true)).toBe(true);
  });
  it('is false for the same run, or when the fresh meta is missing or unreadable', () => {
    expect(ensembleNeeded(m(1), 1, true)).toBe(false);
    expect(ensembleNeeded(null, 1, true)).toBe(false);
    expect(ensembleNeeded(rawEntry(ENSEMBLE_META_KEY, '<html>'), 1, true)).toBe(false);
  });
});

describe('readCapped', () => {
  it('rejects a body without content-length that is over the cap', async () => {
    expect(await readCapped(new Response('abcdef'), 6)).toBe('abcdef');
    expect(await readCapped(new Response('abcdefg'), 6)).toBeNull();
    expect(await readCapped(ok('é')(), 2)).toBe('é');
  });
  it('reads a multi-chunk body as its exact bytes, and rejects it past the cap', async () => {
    const chunks = [ODD(1), ODD(2), new Uint8Array(0), ODD(3)];
    const stream = () => new Response(new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } }));
    const all = new Uint8Array([...ODD(1), ...ODD(2), ...ODD(3)]);
    expect(await readCappedBytes(stream(), all.byteLength)).toEqual(all);
    expect(await readCappedBytes(stream(), all.byteLength - 1)).toBeNull();
  });
});
