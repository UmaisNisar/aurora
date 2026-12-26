import { describe, expect, it } from 'vitest';
import type { ServiceStatus } from '../../../packages/bundle/src/snapshot.ts';
import { decodeSnapshot } from '../../../packages/bundle/src/snapshot-codec.ts';
import { DT_MISSES_PER_IP_HOUR, ORS_DAILY_STOP, ORS_MATRIX_URL, createApp, parseCell, sitesHash } from './app.ts';
import { runScheduled } from './scheduled.ts';
import { FakeKv, POINTS, allOk, makeDeps, type Route } from './test-helpers.ts';

const NOW = new Date('2026-11-30T05:10:00Z');
const CLIM_AT = new Date('2026-11-30T03:55:00Z');
const ENS_AT = new Date('2026-11-30T04:25:00Z');
const SKY_AT = new Date('2026-11-30T05:05:00Z');
const DT = `dt:v1:${sitesHash(POINTS)}:`;

async function setup(opts: { orsKey?: string; routes?: Record<string, Route>; filled?: boolean; kv?: FakeKv; points?: typeof POINTS } = {}) {
  const kv = opts.kv ?? new FakeKv();
  if (opts.filled) {
    await runScheduled(kv, makeDeps(allOk(), CLIM_AT).deps, CLIM_AT); // the clim1 cron
    await runScheduled(kv, makeDeps(allOk(), ENS_AT).deps, ENS_AT); // the ens slot
    await runScheduled(kv, makeDeps(allOk(), SKY_AT).deps, SKY_AT); // the sky slot
    await runScheduled(kv, makeDeps(allOk(), NOW).deps, NOW); // space
  }
  const { deps, calls, logs } = makeDeps(opts.routes ?? {}, NOW);
  if (opts.points) deps.points = opts.points;
  const app = createApp(deps);
  const env = { AURORA_KV: kv, ...(opts.orsKey ? { ORS_API_KEY: opts.orsKey } : {}) };
  const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers }, env);
  /** POST /v1/drive-times with `{"cell": cell}` (or a raw body), from client IP `ip`. */
  const dt = (cell: string, o: { ip?: string; body?: string; type?: string } = {}) =>
    app.request(
      '/v1/drive-times',
      { method: 'POST', headers: { 'content-type': o.type ?? 'application/json', 'cf-connecting-ip': o.ip ?? '203.0.113.7' }, body: o.body ?? JSON.stringify({ cell }) },
      env,
    );
  kv.ops.get = kv.ops.getMeta = kv.ops.put = kv.ops.list = 0;
  return { kv, get, dt, calls, logs, deps };
}

describe('GET /v1/snapshot/:section', () => {
  it('returns the stored bytes verbatim as text/plain (compressible) with an ETag and per-section Cache-Control', async () => {
    const { kv, get } = await setup({ filled: true });
    const res = await get('/v1/snapshot/sky');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"sky-2026-11-30T05:05:00Z"');
    expect(res.headers.get('cache-control')).toBe('public, max-age=600');
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(kv.bytes('snap:sky'));
    expect(decodeSnapshot(kv.bytes('snap:sky')!, 'sky')!.entries.length).toBeGreaterThan(0);
    expect((await get('/v1/snapshot/space')).headers.get('cache-control')).toBe('public, max-age=60');
    expect((await get('/v1/snapshot/ens')).headers.get('cache-control')).toBe('public, max-age=600');
    expect((await get('/v1/snapshot/clim1')).headers.get('cache-control')).toBe('public, max-age=3600');
    expect((await get('/v1/snapshot/clim2')).status).toBe(404); // not fetched yet
    expect((await get('/v1/snapshot/clim')).status).toBe(400); // the old combined section is gone
  });

  it('answers 304 with no body when If-None-Match matches, 200 when it does not', async () => {
    const { get } = await setup({ filled: true });
    const hit = await get('/v1/snapshot/space', { 'if-none-match': 'W/"space-2026-11-30T05:10:00Z"' });
    expect(hit.status).toBe(304);
    expect(hit.headers.get('etag')).toBe('"space-2026-11-30T05:10:00Z"');
    expect(await hit.text()).toBe('');
    expect((await get('/v1/snapshot/space', { 'if-none-match': '"space-2026-11-30T05:00:00Z"' })).status).toBe(200);
  });

  it('reads KV at most once per section per 60 s per isolate, however many requests arrive', async () => {
    const { get, kv, deps } = await setup({ filled: true });
    const res = await Promise.all(Array.from({ length: 50 }, (_, i) => get(`/v1/snapshot/${['space', 'sky', 'ens', 'clim1'][i % 4]}`)));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(new Uint8Array(await res[0]!.arrayBuffer())).toEqual(kv.bytes('snap:space'));
    expect(kv.ops.getMeta).toBe(4);
    deps.now = () => new Date(NOW.getTime() + 60_000);
    await get('/v1/snapshot/sky');
    expect(kv.ops.getMeta).toBe(5);
  });

  it('sends no ETag for a value without metadata, so a changed value is never answered with 304', async () => {
    const { get, kv } = await setup();
    await kv.put('snap:space', '{"schema":1}');
    const res = await get('/v1/snapshot/space', { 'if-none-match': '"space-unknown"' });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeNull();
  });

  it('is 404 before the first fetch and 400 for an unknown section', async () => {
    const { get } = await setup();
    expect((await get('/v1/snapshot/space')).status).toBe(404);
    const bad = await get('/v1/snapshot/../../secrets');
    expect([400, 404]).toContain(bad.status);
    const unknown = await get('/v1/snapshot/weather');
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: 'unknown section' });
  });
});

describe('GET /v1/status', () => {
  it('builds ServiceStatus from the six snapshot heads and the om:cost key, with no list()', async () => {
    const routes = { ...allOk(), 'https://om.test/forecast': () => new Response('', { status: 503 }) };
    const kv = new FakeKv();
    await runScheduled(kv, makeDeps(routes, CLIM_AT).deps, CLIM_AT);
    await runScheduled(kv, makeDeps(routes, SKY_AT).deps, SKY_AT);
    await runScheduled(kv, makeDeps(routes, NOW).deps, NOW);
    kv.data.delete('snap:clim1');
    kv.ops.get = kv.ops.getMeta = kv.ops.list = 0;
    const app = createApp(makeDeps({}, NOW).deps);
    const res = await app.request('/v1/status', {}, { AURORA_KV: kv });
    expect(kv.ops).toMatchObject({ getMeta: 6, get: 1, list: 0 }); // the get is the small om:cost key
    expect(kv.streamsRead).toEqual([]); // metadata only: no snapshot bytes move, however many shards there are
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    const body = (await res.json()) as ServiceStatus;
    expect(body).toMatchObject({ schema: 1, now: '2026-11-30T05:10:00Z', routing: 'unavailable', openMeteoCostToday: 62 }); // from om:cost: one clim year (31) + sky (31); a failed request still counts its reserved cost
    expect(Object.keys(body.sections)).toEqual(['space', 'sky', 'ens', 'clim1', 'clim2', 'clim3']);
    expect([body.sections.ens, body.sections.clim1, body.sections.clim2, body.sections.clim3]).toEqual([null, null, null, null]);
    // The forecast failed with nothing to keep, so no run metadata is stored for it either.
    expect(body.sections.sky).toEqual({ fetchedAt: '2026-11-30T05:05:00Z', entries: [], failures: [{ key: 'om-forecast', reason: 'HTTP 503', at: '2026-11-30T05:05:00Z' }] });
    expect(body.sections.space!.entries).toEqual([
      { key: 'swpc-kp-forecast', retrievedAt: '2026-11-30T05:10:00Z', status: 200 },
      { key: 'gfz-kp-ensemble', retrievedAt: '2026-11-30T05:10:00Z', status: 200 },
    ]);
  });

  it('reuses the built status for 60 s per isolate: two calls within a minute read KV once', async () => {
    const { get, kv, deps } = await setup({ filled: true });
    const first = await (await get('/v1/status')).json();
    deps.now = () => new Date(NOW.getTime() + 59_000);
    expect(await (await get('/v1/status')).json()).toEqual(first);
    expect(kv.ops).toMatchObject({ getMeta: 6, list: 0 });
    deps.now = () => new Date(NOW.getTime() + 60_000);
    expect(((await (await get('/v1/status')).json()) as ServiceStatus).now).toBe('2026-11-30T05:11:00Z');
    expect(kv.ops).toMatchObject({ getMeta: 12, list: 0 });
  });

  it('reports routing "ors" when the key is configured', async () => {
    const { get } = await setup({ orsKey: 'k' });
    expect(((await (await get('/v1/status')).json()) as ServiceStatus).routing).toBe('ors');
  });
});

describe('POST /v1/drive-times', () => {
  const durations = [[1800, null]];
  const orsOk: Route = () => new Response(JSON.stringify({ durations }), { status: 200 });

  it('accepts only 0.05° grid cells inside the bounding box', async () => {
    expect(parseCell('44.35,-79.3')).toEqual({ lat: 44.35, lon: -79.3, id: '44.35,-79.30' });
    expect(parseCell('44.33,-79.30')).toBeNull();
    expect(parseCell('10.00,10.00')).toBeNull();
    for (const out of ['40.95,-79.30', '57.05,-79.30', '44.35,-96.05', '44.35,-73.95']) expect(parseCell(out), out).toBeNull();
    expect(parseCell('41.00,-96.00')?.id).toBe('41.00,-96.00');
    expect(parseCell('57.00,-74.00')?.id).toBe('57.00,-74.00');
    const { dt } = await setup({ orsKey: 'k' });
    for (const cell of ['', 'abc', '44.33,-79.30', '10.00,10.00', '44.35;-79.30', '44.35,-79.30,1', '1e1,2']) {
      expect((await dt(cell)).status, cell).toBe(400);
    }
    expect((await dt('', { body: '{"cell":"44.35,-79.30","x":1}' })).status).toBe(400); // extra fields
    expect((await dt('', { body: '{"cell":44.35}' })).status).toBe(400);
    expect((await dt('', { body: 'not json' })).status).toBe(400);
    expect((await dt('', { body: JSON.stringify({ cell: '44.35,-79.30', pad: 'x'.repeat(200) }) })).status).toBe(413);
    expect((await dt('44.35,-79.30', { type: 'text/plain' })).status).toBe(415);
    expect((await dt('44.35,-79.30', { type: 'application/jsonx' })).status).toBe(415);
  });

  it('answers GET (the cell would be in the URL, which Workers Logs record) with 405', async () => {
    const { get, calls } = await setup({ orsKey: 'k' });
    const res = await get('/v1/drive-times?cell=44.35,-79.30');
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
    expect(calls).toHaveLength(0);
  });

  it('is 503 "unavailable" without an ORS key and calls nothing', async () => {
    const { dt, calls, kv } = await setup();
    const res = await dt('44.35,-79.30');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ routing: 'unavailable' });
    expect(calls).toHaveLength(0);
    expect(kv.ops.put).toBe(0);
  });

  it('calls the ORS matrix once on a miss, caches 30 days, then serves the cache', async () => {
    const { dt, calls, kv } = await setup({ orsKey: 'secret-key', routes: { [ORS_MATRIX_URL]: orsOk } });
    const first = await dt('44.35,-79.3');
    expect(first.status).toBe(200);
    const body = (await first.json()) as { attribution: string };
    expect(body).toMatchObject({ cell: '44.35,-79.30', computedAt: '2026-11-30T05:10:00Z', provider: 'openrouteservice', minutes: { 'on-0001': 30, 'on-0002': null } });
    expect(body.attribution).toContain('openrouteservice');
    expect(calls).toHaveLength(1);
    const init = calls[0]!.init!;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('secret-key');
    expect(JSON.parse(init.body as string)).toEqual({
      locations: [[-79.3, 44.35], ...POINTS.map((p) => [p.lon, p.lat])],
      sources: [0],
      destinations: [1, 2],
      metrics: ['duration'],
    });
    expect(kv.data.get(`${DT}44.35,-79.30`)!.expirationTtl).toBe(30 * 24 * 3600);
    expect(kv.data.get('ors:count:2026-11-30')!.value).toBe('1');

    const second = await dt('44.35,-79.30');
    expect(await second.json()).toEqual(body);
    expect(calls).toHaveLength(1);
    expect(kv.data.get('ors:count:2026-11-30')!.value).toBe('1');
  });

  it('refuses new cells once 50 ORS requests were made today, but still serves cached ones', async () => {
    expect(ORS_DAILY_STOP).toBe(50);
    const { dt, calls, kv } = await setup({ orsKey: 'k', routes: { [ORS_MATRIX_URL]: orsOk } });
    await kv.put('ors:count:2026-11-30', '49');
    expect((await dt('44.35,-79.30')).status).toBe(200);
    expect(kv.data.get('ors:count:2026-11-30')!.value).toBe('50');
    const res = await dt('44.40,-79.30');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ routing: 'unavailable', reason: 'daily budget' });
    expect(calls).toHaveLength(1);
    expect((await dt('44.35,-79.30')).status).toBe(200);
  });

  it('keys the cache by a hash of the site list, so a changed site list misses it', async () => {
    const routes = { [ORS_MATRIX_URL]: orsOk };
    const a = await setup({ orsKey: 'k', routes });
    await a.dt('44.35,-79.30');
    const moved = [POINTS[0]!, { ...POINTS[1]!, lat: POINTS[1]!.lat + 0.01 }];
    expect(sitesHash(moved)).not.toBe(sitesHash(POINTS));
    expect(sitesHash([...POINTS])).toBe(sitesHash(POINTS));
    const b = await setup({ orsKey: 'k', routes, kv: a.kv, points: moved });
    expect((await b.dt('44.35,-79.30')).status).toBe(200);
    expect(b.calls).toHaveLength(1);
    expect(a.kv.data.has(`dt:v1:${sitesHash(moved)}:44.35,-79.30`)).toBe(true);
  });

  it('limits each client IP to 20 cache misses an hour per isolate, without logging or storing the IP', async () => {
    expect(DT_MISSES_PER_IP_HOUR).toBe(20);
    const { dt, deps, calls, kv, logs } = await setup({ orsKey: 'k', routes: { [ORS_MATRIX_URL]: orsOk } });
    const cell = (i: number) => `${(44 + i * 0.05).toFixed(2)},-79.30`;
    for (let i = 0; i < 20; i++) expect((await dt(cell(i), { ip: '198.51.100.9' })).status).toBe(200);
    const limited = await dt(cell(20), { ip: '198.51.100.9' });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'too many requests' });
    expect(calls).toHaveLength(20);
    expect((await dt(cell(0), { ip: '198.51.100.9' })).status).toBe(200); // cache hits are not limited
    expect((await dt(cell(20), { ip: '198.51.100.10' })).status).toBe(200); // another IP has its own allowance
    deps.now = () => new Date(NOW.getTime() + 3_600_000);
    expect((await dt(cell(21), { ip: '198.51.100.9' })).status).toBe(200); // a new hour
    for (const l of logs) expect(l).not.toContain('198.51.100');
    for (const [k, v] of kv.data) expect(`${k} ${v.value}`).not.toContain('198.51.100');
  });

  it('returns a generic 502 on an ORS error or malformed reply, caches nothing, and never logs the cell', async () => {
    const bad: Route = () => new Response('{"error":"quota for key secret-key"}', { status: 403 });
    const { dt, kv, logs } = await setup({ orsKey: 'secret-key', routes: { [ORS_MATRIX_URL]: bad } });
    const res = await dt('44.35,-79.30');
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret');
    expect(kv.data.has(`${DT}44.35,-79.30`)).toBe(false);

    const short: Route = () => new Response(JSON.stringify({ durations: [[60]] }), { status: 200 });
    const s2 = await setup({ orsKey: 'k', routes: { [ORS_MATRIX_URL]: short } });
    expect((await s2.dt('44.35,-79.30')).status).toBe(502);

    for (const l of [...logs, ...s2.logs]) expect(l).not.toMatch(/44\.35|79\.3|secret/);
    expect(logs.length + s2.logs.length).toBe(2);
  });
});

describe('unknown routes', () => {
  it('answer a JSON 404', async () => {
    const { get } = await setup();
    const res = await get('/v1/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not found' });
  });
});
