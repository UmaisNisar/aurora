import { describe, expect, it } from 'vitest';
import { TICK_KEY } from './alerts.ts';
import { createApp } from './app.ts';
import catalog from '../../../data/sites/forecast-sites.json';
import { shardCount } from '../../../packages/bundle/src/snapshot.ts';
import { ORS_DAILY_STOP } from './app.ts';
import { EVICT_AFTER_MS, INDEX_KEY, OUTCOME_WRITES_PER_NIGHT, deviceKey, evictable, readDevice, type DeviceRecord } from './device-store.ts';
import { ALERTS_KV_WRITES_WORST, CHANGES_PER_DAY, MAX_DEVICES, NEW_DEVICES_PER_DAY, TESTS_PER_DAY } from './devices.ts';
import { OVATION_URL } from './outcomes.ts';
import { cronKvWritesWorst } from './scheduled.ts';
import { FakeKv, makeDeps, type Route } from './test-helpers.ts';
import { b64urlEncode } from './webpush.ts';

const NOW = new Date('2026-12-03T22:00:00Z');
// RFC 8291 §5 receiver keys: a valid P-256 point and auth secret.
const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const ENDPOINT = 'https://web.push.apple.com/QGuMn1aN';
/** 65 bytes starting 0x04, but not a point on P-256 (the last byte of a valid key flipped). */
const OFF_CURVE = (() => {
  const b = Uint8Array.from(atob(KEYS.p256dh.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  b[64] = b[64]! ^ 1;
  return b64urlEncode(b);
})();
const alerts = (o: Record<string, unknown> = {}) => ({ subscription: { endpoint: ENDPOINT, expirationTime: null, keys: KEYS }, kpThreshold: 4.67, quietHours: { start: '23:30', end: '06:00', timeZone: 'America/Toronto' }, nightlyCap: 2, ...o });

async function vapid() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    VAPID_PRIVATE_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
    VAPID_PUBLIC_KEY: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)),
    VAPID_SUBJECT: 'https://aurora.example',
  };
}

async function setup(o: { routes?: Record<string, Route>; env?: Record<string, string>; push?: boolean } = {}) {
  const kv = new FakeKv();
  const pushStatus = { value: 201 };
  const routes: Record<string, Route> = { [ENDPOINT]: () => new Response(null, { status: pushStatus.value }), ...o.routes };
  const { deps, calls, logs } = makeDeps(routes, NOW);
  const app = createApp(deps);
  const env = { AURORA_KV: kv, APP_URL: 'https://aurora.example', ...(o.push === false ? {} : await vapid()), ...o.env };
  const req = (method: string, path: string, init: { secret?: string; body?: unknown; type?: string; auth?: string } = {}) =>
    app.request(path, {
      method,
      headers: {
        ...(init.body !== undefined ? { 'content-type': init.type ?? 'application/json' } : {}),
        ...(init.secret ? { authorization: `Bearer ${init.secret}` } : {}),
        ...(init.auth ? { authorization: init.auth } : {}),
      },
      ...(init.body !== undefined ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) } : {}),
    }, env);
  const register = async () => (await (await req('POST', '/v1/devices')).json()) as { deviceId: string; deviceSecret: string };
  return { kv, req, register, calls, logs, pushStatus };
}

describe('device registry', () => {
  it('registers a device, shows the secret once and stores only its SHA-256 and the index', async () => {
    const { kv, req } = await setup();
    const res = await req('POST', '/v1/devices');
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { deviceId, deviceSecret } = (await res.json()) as { deviceId: string; deviceSecret: string };
    expect(deviceId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(deviceSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = (await kv.get(deviceKey(deviceId)))!;
    expect(stored).not.toContain(deviceSecret);
    const digest = b64urlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceSecret))));
    expect(JSON.parse(stored).secretHash).toBe(digest);
    expect(kv.data.get(deviceKey(deviceId))!.expirationTtl).toBe(45 * 24 * 3600);
    expect(JSON.parse((await kv.get(INDEX_KEY))!).devices).toEqual([{ id: deviceId, day: '2026-12-03' }]);
    expect(kv.ops.put).toBe(2);
  });

  it(`caps new devices at ${NEW_DEVICES_PER_DAY} a day and ${MAX_DEVICES} in all, freeing slots of expired devices`, async () => {
    const { kv, req } = await setup();
    for (let i = 0; i < NEW_DEVICES_PER_DAY; i++) expect((await req('POST', '/v1/devices')).status).toBe(201);
    expect((await req('POST', '/v1/devices')).status).toBe(503);
    const old = Array.from({ length: MAX_DEVICES - NEW_DEVICES_PER_DAY }, (_, i) => ({ id: `old${String(i).padStart(19, '0')}`, day: '2026-11-01' }));
    const idx = JSON.parse((await kv.get(INDEX_KEY))!);
    await kv.put(INDEX_KEY, JSON.stringify({ v: 1, devices: [...old, ...idx.devices.map((d: { id: string }) => ({ ...d, day: '2026-12-02' }))] }));
    const working = (o: Partial<DeviceRecord> = {}): DeviceRecord => ({ v: 1, secretHash: 'h', createdAt: '2026-11-01T00:00:00Z', alerts: null, night: null, lastSentAt: null, failingSince: null, tests: null, changes: null, lastOkAt: '2026-12-03T00:00:00Z', ...o });
    for (const d of old) await kv.put(deviceKey(d.id), JSON.stringify(working()));
    expect((await req('POST', '/v1/devices')).status).toBe(503); // full
    await kv.delete(deviceKey(old[0]!.id)); // expired
    expect((await req('POST', '/v1/devices')).status).toBe(201);
    expect(JSON.parse((await kv.get(INDEX_KEY))!).devices.some((d: { id: string }) => d.id === old[0]!.id)).toBe(false);
    // Full again: a device whose pushes have failed for over 48 h is evicted to make room; a working one is kept.
    await kv.put(deviceKey(old[1]!.id), JSON.stringify(working({ failingSince: '2026-12-01T21:00:00Z', alerts: { kpThreshold: 5 } as unknown as DeviceRecord['alerts'] })));
    expect((await req('POST', '/v1/devices')).status).toBe(201);
    expect(kv.data.has(deviceKey(old[1]!.id))).toBe(false);
    expect(kv.data.has(deviceKey(old[2]!.id))).toBe(true);
  });

  it('requires REGISTRATION_CODE when it is set, and says so with the public key', async () => {
    const open = await setup();
    expect(await (await open.req('GET', '/v1/push/public-key')).json()).toMatchObject({ registrationCode: false });
    const locked = await setup({ env: { REGISTRATION_CODE: 'aurora-borealis-2026' } });
    expect(await (await locked.req('GET', '/v1/push/public-key')).json()).toMatchObject({ registrationCode: true });
    for (const auth of [undefined, 'Bearer wrong', 'Bearer aurora-borealis-202', 'aurora-borealis-2026']) {
      expect((await locked.req('POST', '/v1/devices', auth ? { auth } : {})).status).toBe(401);
    }
    expect((await locked.req('POST', '/v1/devices', { secret: 'aurora-borealis-2026' })).status).toBe(201);
    expect(locked.kv.ops.put).toBe(2); // refused attempts write nothing; one registration = device + index
  });

  it('denies every device endpoint without the right secret, alike for unknown ids', async () => {
    const { req, register } = await setup();
    const { deviceId, deviceSecret } = await register();
    const other = await register();
    const wrong = [{}, { secret: other.deviceSecret }, { auth: `Basic ${deviceSecret}` }, { secret: `${deviceSecret}x` }];
    for (const init of wrong) {
      expect((await req('GET', `/v1/devices/${deviceId}`, init)).status).toBe(401);
      expect((await req('PUT', `/v1/devices/${deviceId}/alerts`, { ...init, body: alerts() })).status).toBe(401);
      expect((await req('POST', `/v1/devices/${deviceId}/test`, init)).status).toBe(401);
      expect((await req('DELETE', `/v1/devices/${deviceId}`, init)).status).toBe(401);
    }
    expect((await req('GET', `/v1/devices/${'A'.repeat(22)}`, { secret: deviceSecret })).status).toBe(401);
    expect((await req('GET', '/v1/devices/short', { secret: deviceSecret })).status).toBe(401);
    expect((await req('GET', `/v1/devices/${deviceId}`, { secret: deviceSecret })).status).toBe(200);
  });

  it('validates alert settings: push service hosts only, valid keys, no extra fields such as a location', async () => {
    const { req, register, kv } = await setup();
    const { deviceId: id, deviceSecret: secret } = await register();
    const put = (body: unknown, type?: string) => req('PUT', `/v1/devices/${id}/alerts`, { secret, body, ...(type ? { type } : {}) });
    const sub = (o: Record<string, unknown>) => alerts({ subscription: { endpoint: ENDPOINT, keys: KEYS, ...o } });
    const bad = [
      sub({ endpoint: 'https://evil.example/push' }), sub({ endpoint: 'http://web.push.apple.com/x' }), sub({ endpoint: 'https://u:p@web.push.apple.com/x' }),
      sub({ keys: { ...KEYS, p256dh: KEYS.p256dh.slice(0, 40) } }), sub({ keys: { ...KEYS, auth: 'AAAA' } }), sub({ keys: { ...KEYS, p256dh: OFF_CURVE } }),
      alerts({ kpThreshold: 9.5 }), alerts({ kpThreshold: '5' }), alerts({ nightlyCap: 4 }), alerts({ nightlyCap: 1.5 }),
      alerts({ quietHours: { start: '24:00', end: '06:00', timeZone: 'America/Toronto' } }), alerts({ quietHours: { start: '06:00', end: '06:00', timeZone: 'America/Toronto' } }),
      alerts({ quietHours: { start: '23:00', end: '06:00', timeZone: 'Mars/Olympus' } }),
      alerts({ originCell: '44.35,-79.30' }), alerts({ lat: 44.3 }),
    ];
    for (const b of bad) expect((await put(b)).status, JSON.stringify(b)).toBe(400);
    expect((await put('{not json')).status).toBe(400);
    expect((await put(alerts(), 'text/plain')).status).toBe(415);
    expect((await put({ ...alerts(), pad: 'x'.repeat(3000) })).status).toBe(413);
    expect((await readDevice(kv, id))!.alerts).toBeNull();
    expect((await put(alerts())).status).toBe(204);
    expect((await readDevice(kv, id))!.alerts).toEqual({ subscription: { endpoint: ENDPOINT, keys: KEYS }, kpThreshold: 4.67, quietHours: { start: '23:30', end: '06:00', timeZone: 'America/Toronto' }, nightlyCap: 2 });
  });

  it(`writes only on change (the app re-syncs on every open), at most ${CHANGES_PER_DAY} changes a day, and re-adds a lost index entry`, async () => {
    const { req, register, kv } = await setup();
    const { deviceId: id, deviceSecret: secret } = await register();
    const put = (b: unknown) => req('PUT', `/v1/devices/${id}/alerts`, { secret, body: b });
    await put(alerts());
    kv.ops.put = 0;
    for (let i = 0; i < 5; i++) expect((await put(alerts())).status).toBe(204);
    expect(kv.ops.put).toBe(0);
    for (let i = 1; i < CHANGES_PER_DAY; i++) expect((await put(alerts({ kpThreshold: 4 + i / 10 }))).status).toBe(204);
    expect((await put(alerts({ kpThreshold: 2 }))).status).toBe(429);
    expect((await put(alerts({ kpThreshold: 4 + (CHANGES_PER_DAY - 1) / 10 }))).status).toBe(204); // unchanged still fine
    await kv.put(INDEX_KEY, JSON.stringify({ v: 1, devices: [] }));
    await put(alerts({ kpThreshold: 4 + (CHANGES_PER_DAY - 1) / 10 }));
    expect(JSON.parse((await kv.get(INDEX_KEY))!).devices.map((d: { id: string }) => d.id)).toEqual([id]);
  });

  it('reports health from the last alert tick, and erases everything on DELETE', async () => {
    const { req, register, kv } = await setup();
    const { deviceId: id, deviceSecret: secret } = await register();
    const health = async () => (await (await req('GET', `/v1/devices/${id}`, { secret })).json()) as Record<string, unknown>;
    expect(await health()).toEqual({ lastCheckedAt: null, lastSentAt: null, healthy: false });
    await req('PUT', `/v1/devices/${id}/alerts`, { secret, body: alerts() });
    await kv.put(TICK_KEY, JSON.stringify({ v: 1, at: '2026-12-03T21:42:00Z', night: '2026-12-03', kp: 3, src: 'forecast' }));
    expect(await health()).toEqual({ lastCheckedAt: '2026-12-03T21:42:00Z', lastSentAt: null, healthy: true });
    await kv.put(TICK_KEY, JSON.stringify({ v: 1, at: '2026-12-03T21:00:00Z', night: '2026-12-03', kp: 3, src: 'forecast' }));
    expect((await health()).healthy).toBe(false); // the tick has stopped
    expect((await req('DELETE', `/v1/devices/${id}`, { secret })).status).toBe(204);
    expect(kv.data.has(deviceKey(id))).toBe(false);
    expect(JSON.parse((await kv.get(INDEX_KEY))!).devices).toEqual([]);
    expect((await req('GET', `/v1/devices/${id}`, { secret })).status).toBe(401);
  });

  it(`sends a test alert (≤ ${TESTS_PER_DAY} a day), and drops a subscription the push service says is gone`, async () => {
    const { req, register, kv, calls, pushStatus } = await setup();
    const { deviceId: id, deviceSecret: secret } = await register();
    const test = () => req('POST', `/v1/devices/${id}/test`, { secret });
    expect((await test()).status).toBe(409); // no subscription yet
    await req('PUT', `/v1/devices/${id}/alerts`, { secret, body: alerts() });
    expect((await test()).status).toBe(202);
    expect((await readDevice(kv, id))!.lastOkAt).toBe('2026-12-03T22:00:00Z'); // counts as a working device (no eviction)
    const push = calls.find((c) => c.url === ENDPOINT)!;
    expect((push.init!.headers as Record<string, string>)['Content-Encoding']).toBe('aes128gcm');
    pushStatus.value = 500;
    expect((await test()).status).toBe(502);
    expect((await readDevice(kv, id))!.failingSince).toBe('2026-12-03T22:00:00Z');
    pushStatus.value = 410;
    expect((await test()).status).toBe(410);
    expect((await readDevice(kv, id))!).toMatchObject({ alerts: null, tests: { day: '2026-12-03', n: 3 } });
    await req('PUT', `/v1/devices/${id}/alerts`, { secret, body: alerts() });
    expect((await test()).status).toBe(429);
  });

  it('serves the VAPID public key, and says push is unavailable without one', async () => {
    const on = await setup();
    const res = await on.req('GET', '/v1/push/public-key');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { key: string }).key).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const off = await setup({ push: false });
    expect((await off.req('GET', '/v1/push/public-key')).status).toBe(503);
    const { deviceId: id, deviceSecret: secret } = await off.register();
    await off.req('PUT', `/v1/devices/${id}/alerts`, { secret, body: alerts() });
    expect((await off.req('POST', `/v1/devices/${id}/test`, { secret })).status).toBe(503);
  });
});

describe('KV budget', () => {
  it('keeps alerts and outcome reports beside the cron within KV Free (1,000 writes a day)', () => {
    const cron = cronKvWritesWorst(shardCount(catalog.sites.length)); // the live catalog's shards
    const ors = ORS_DAILY_STOP * 2; // counter + cache per miss
    expect(cron + ALERTS_KV_WRITES_WORST + ors).toBeLessThanOrEqual(1000);
  });
});

const outcome = (o: Record<string, unknown> = {}) => ({ siteId: 'on-0042', night: '2026-12-02', eye: true, camera: 'not-tried', sky: 'partly', methodVersion: 'm1', stateShown: 'possible', pShown: 0.18, expedition: false, ...o });

describe('POST /v1/devices/:id/outcomes and the admin read', () => {
  async function reporter(env: Record<string, string> = {}) {
    const w = await setup({ env });
    const { deviceId: id, deviceSecret: secret } = await w.register();
    w.kv.ops.put = w.kv.ops.list = 0;
    return { ...w, id, post: (body: unknown, o: { type?: string; secret?: string } = {}) => w.req('POST', `/v1/devices/${id}/outcomes`, { secret: o.secret ?? secret, body, ...(o.type ? { type: o.type } : {}) }) };
  }

  it('needs the device secret, stores one report per write under night and device with no list(), and dedupes repeats', async () => {
    const { post, kv, id, register, req } = await reporter();
    const other = await register();
    kv.ops.put = 0;
    expect((await post(outcome(), { secret: other.deviceSecret })).status).toBe(401);
    expect((await req('POST', '/v1/outcomes', { body: outcome() })).status).toBe(404); // the old open path is gone
    expect((await post(outcome())).status).toBe(204);
    expect((await post(outcome())).status).toBe(204); // the same report again: nothing written
    expect([kv.ops.put, kv.ops.list]).toEqual([1, 0]);
    expect(JSON.parse((await kv.get(`outcome:2026-12-02:${id}`))!)).toEqual({ v: 1, writes: 1, reports: { 'on-0042': { ...outcome(), receivedAt: '2026-12-03T22:00:00Z' } } });
  });

  it('rejects anything outside the schema, and nights in the future or more than 2 days back', async () => {
    const { post, kv } = await reporter();
    const bad = [
      outcome({ siteId: 'on-42' }), outcome({ night: '2026-12-04' }), outcome({ night: '2026-11-30' }), outcome({ night: '2026-02-30' }), outcome({ eye: 'yes' }),
      outcome({ camera: 'maybe' }), outcome({ sky: 'foggy' }), outcome({ stateShown: 'great' }), outcome({ pShown: 18 }), outcome({ methodVersion: 'x'.repeat(30) }),
      outcome({ lat: 44.3, lon: -79.3 }), outcome({ expedition: undefined }),
    ];
    for (const b of bad) expect((await post(b)).status, JSON.stringify(b)).toBe(400);
    expect((await post(outcome({ night: '2026-12-01', pShown: null }))).status).toBe(204);
    expect((await post(outcome(), { type: 'text/plain' })).status).toBe(415);
    expect(kv.ops.put).toBe(1);
  });

  it(`allows ${OUTCOME_WRITES_PER_NIGHT} writes per device and night (changed reports or new sites), then refuses`, async () => {
    const { post } = await reporter();
    for (const site of ['on-0001', 'on-0002']) expect((await post(outcome({ siteId: site }))).status).toBe(204);
    expect((await post(outcome({ siteId: 'on-0001', eye: false }))).status).toBe(204); // a changed report overwrites
    expect((await post(outcome({ siteId: 'on-0003' }))).status).toBe(429);
    expect((await post(outcome({ siteId: 'on-0001', eye: false }))).status).toBe(204); // repeats stay free
    expect((await post(outcome({ night: '2026-12-03' }))).status).toBe(204); // another night has its own cap
  });

  it('lets only the admin token read reports, without device ids, and nobody when the token is unset', async () => {
    const { post, req, id } = await reporter({ ADMIN_TOKEN: 'correct-horse-battery-staple' });
    await post(outcome());
    for (const auth of [undefined, 'Bearer wrong', 'Bearer correct-horse-battery-stapl', 'correct-horse-battery-staple']) {
      expect((await req('GET', '/v1/admin/outcomes?night=2026-12-02', auth ? { auth } : {})).status).toBe(401);
    }
    const ok = await req('GET', '/v1/admin/outcomes?night=2026-12-02', { secret: 'correct-horse-battery-staple' });
    expect(ok.status).toBe(200);
    const text = await ok.text();
    expect(JSON.parse(text)).toMatchObject({ night: '2026-12-02', count: 1, outcomes: [outcome()] });
    expect(text).not.toContain(id);
    expect((await req('GET', '/v1/admin/outcomes?night=yesterday', { secret: 'correct-horse-battery-staple' })).status).toBe(400);
    const unset = await setup();
    expect((await unset.req('GET', '/v1/admin/outcomes?night=2026-12-02', { secret: 'anything' })).status).toBe(401);
  });
});

describe('GET /v1/ovation', () => {
  it('passes the SWPC body through byte for byte without reading it, with a short Cache-Control', async () => {
    const bytes = new TextEncoder().encode('{"Observation Time":"2026-12-03T21:55:00Z","coordinates":[[0,0,1]]}');
    let pulled = false;
    const body = new ReadableStream<Uint8Array>({ pull: (c) => { pulled = true; c.enqueue(bytes); c.close(); } }, { highWaterMark: 0 });
    const { req, calls } = await setup({ routes: { [OVATION_URL]: () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }) } });
    const res = await req('GET', '/v1/ovation');
    expect(pulled).toBe(false); // the handler returned without reading the upstream body
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(calls.map((c) => c.url)).toEqual([OVATION_URL]);
  });

  it('answers a generic 502 when SWPC fails, with no upstream detail', async () => {
    const down = await setup({ routes: { [OVATION_URL]: () => new Response('<html>internal stack trace</html>', { status: 503 }) } });
    const res = await down.req('GET', '/v1/ovation');
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'nowcast unavailable' });
    expect((await (await setup()).req('GET', '/v1/ovation')).status).toBe(502); // network error
  });
});

describe('eviction of reports-only devices', () => {
  const base: DeviceRecord = { v: 1, secretHash: 'h', createdAt: '2026-12-01T00:00:00Z', alerts: null, night: null, lastSentAt: null, failingSince: null, tests: null, changes: null };
  const later = Date.parse(base.createdAt) + EVICT_AFTER_MS + 3600_000;
  it('keeps a device without an alert subscription past 48 h (it can never have a push accepted), evicts one with alerts and no accepted push', () => {
    expect(evictable(base, later)).toBe(false);
    const withAlerts = { ...base, alerts: { kpThreshold: 5 } } as unknown as DeviceRecord;
    expect(evictable(withAlerts, later)).toBe(true);
  });
});
