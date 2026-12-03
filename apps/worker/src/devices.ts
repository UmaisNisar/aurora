import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { HEALTHY_TICK_MS, notificationPayload, readTick } from './alerts.ts';
import {
  DEVICE_ID_RE, DEVICE_SECRET_RE, FAIL_WRITES_PER_DAY, OUTCOME_NIGHTS_BACK, OUTCOME_WRITES_PER_NIGHT, bearer, deviceKey, evictable, randomB64url, readDevice, readIndex, secretMatches, sha256, tokenMatches,
  writeDevice, writeIndex, type AlertPrefs, type DeviceRecord,
} from './device-store.ts';
import { readCapped } from './fetcher.ts';
import { isoNoMs, utcDay, type Bindings, type Deps } from './types.ts';
import { b64urlEncode, createPusher, decodeKeys, isPushServiceHost, isValidP256, type Pusher } from './webpush.ts';

/**
 * Limits, chosen so alerts and outcome reports fit beside the cron in KV Free's 1,000 writes a day. Worst case per UTC
 * day (KV_BUDGET; per-device limits live in the device record, so they cost no extra write):
 *   alerts:tick       a write per tick while tonight is evaluated (noon–05:00 Toronto, 17 h = 102 ticks), else only
 *                     the 30-min heartbeat (7 h ≈ 15): ≤ 117
 *   registrations     NEW_DEVICES_PER_DAY × 2 (device + index)
 *   per device        CHANGES_PER_DAY + TESTS_PER_DAY + nightly cap 3 + FAIL_WRITES_PER_DAY + gone 1 + TTL refresh 1
 *   index rewrites    deletions and evictions: ≤ MAX_DEVICES + NEW_DEVICES_PER_DAY (plus as many KV deletes)
 *   outcome reports   OUTCOME_WRITES_PER_NIGHT per device and night × the nights accepted on one day
 * devices.test.ts ("KV budget") adds this to the cron's worst case (scheduled.ts) and the ORS stop (app.ts) and
 * checks the sum stays ≤ 1,000. Typical: tick ~60 + a few device writes. Lists: only the admin read lists.
 * Residual risk: anyone can register (unless REGISTRATION_CODE is set) and a real browser subscription passes every
 * check, so someone with MAX_DEVICES working subscriptions can still fill the cap until they are deleted.
 */
export const MAX_DEVICES = 6;
export const NEW_DEVICES_PER_DAY = 3;
export const TESTS_PER_DAY = 3;
export const CHANGES_PER_DAY = 3;
/** An unchanged PUT re-sync rewrites the device (renewing its 45-day TTL, device-store.ts) at most this often. */
const REFRESH_AFTER_MS = 7 * 24 * 3600 * 1000;
export const KV_BUDGET = {
  tick: 17 * 6 + Math.ceil((7 * 60) / 30) + 1,
  registrations: NEW_DEVICES_PER_DAY * 2,
  perDevice: CHANGES_PER_DAY + TESTS_PER_DAY + 3 + FAIL_WRITES_PER_DAY + 1 + 1,
  indexRewrites: MAX_DEVICES + NEW_DEVICES_PER_DAY,
  outcomesPerDevice: OUTCOME_WRITES_PER_NIGHT * (OUTCOME_NIGHTS_BACK + 1),
} as const;
export const ALERTS_KV_WRITES_WORST = KV_BUDGET.tick + KV_BUDGET.registrations + KV_BUDGET.indexRewrites + MAX_DEVICES * (KV_BUDGET.perDevice + KV_BUDGET.outcomesPerDevice);
const ALERTS_MAX_BODY = 2048;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const timeZone = z.string().min(1).max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
});
const b64url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).max(200);
const alertsBody = z.object({
  subscription: z.object({
    endpoint: z.string().max(1024).url().refine((u) => { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password && isPushServiceHost(x.hostname); }),
    // PushSubscription.toJSON() also has expirationTime; accepted and not stored.
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: b64url, auth: b64url }).strict().refine((k) => decodeKeys(k) !== null),
  }).strict(),
  kpThreshold: z.number().min(0).max(9),
  quietHours: z.object({ start: hhmm, end: hhmm, timeZone }).strict().refine((q) => q.start !== q.end).nullable(),
  nightlyCap: z.number().int().min(1).max(3),
}).strict();

const noStore = { 'Cache-Control': 'no-store' };
const unauthorized = (c: Context) => c.json({ error: 'unauthorized' }, 401, noStore);

/** The device whose secret is in the Authorization header, or null (unknown id, malformed or wrong secret alike). */
export async function authorised(c: Context<{ Bindings: Bindings }>): Promise<{ id: string; rec: DeviceRecord } | null> {
  const id = c.req.param('id') ?? '';
  const secret = bearer(c.req.header('authorization'));
  if (!DEVICE_ID_RE.test(id) || !secret || !DEVICE_SECRET_RE.test(secret)) return null;
  const rec = await readDevice(c.env.AURORA_KV, id);
  return rec && (await secretMatches(secret, rec.secretHash)) ? { id, rec } : null;
}

const bump = (counter: { day: string; n: number } | null, day: string) => ({ day, n: counter?.day === day ? counter.n + 1 : 1 });
const used = (counter: { day: string; n: number } | null, day: string) => (counter?.day === day ? counter.n : 0);

export function pusherFor(env: Bindings, deps: Pick<Deps, 'fetch' | 'now'>): Pusher | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  return createPusher({ publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT }, (u, i) => deps.fetch(u, i), () => Math.floor(deps.now().getTime() / 1000));
}

export function deviceRoutes(app: Hono<{ Bindings: Bindings }>, deps: Deps) {
  app.get('/v1/push/public-key', (c) => {
    const key = c.env.VAPID_PUBLIC_KEY;
    if (!key) return c.json({ error: 'push unavailable' }, 503, noStore);
    // registrationCode: whether POST /v1/devices needs the optional REGISTRATION_CODE (the phone then asks for it).
    return c.json({ key, registrationCode: !!c.env.REGISTRATION_CODE }, 200, { 'Cache-Control': 'public, max-age=3600' });
  });

  app.post('/v1/devices', async (c) => {
    if (c.env.REGISTRATION_CODE && !(await tokenMatches(bearer(c.req.header('authorization')), c.env.REGISTRATION_CODE))) return unauthorized(c);
    const kv = c.env.AURORA_KV;
    const now = deps.now();
    const day = utcDay(now);
    const idx = await readIndex(kv);
    let devices = idx.devices;
    if (devices.length >= MAX_DEVICES) {
      // Expired (unused for 45 days) or deleted devices leave stale ids behind, and devices whose pushes never worked
      // or have failed for 48 h are evicted (device-store.ts evictable); drop them before refusing.
      const recs = await Promise.all(devices.map((d) => readDevice(kv, d.id)));
      for (const [i, r] of recs.entries()) if (r && evictable(r, now.getTime())) await kv.delete(deviceKey(devices[i]!.id));
      devices = devices.filter((_, i) => recs[i] && !evictable(recs[i]!, now.getTime()));
    }
    // Best effort under concurrency (KV is eventually consistent); the margins in KV_BUDGET absorb a small overshoot.
    if (devices.length >= MAX_DEVICES || devices.filter((d) => d.day === day).length >= NEW_DEVICES_PER_DAY) {
      return c.json({ error: 'registration unavailable' }, 503, { ...noStore, 'Retry-After': '86400' });
    }
    const id = randomB64url(16);
    const secret = randomB64url(32);
    const rec: DeviceRecord = { v: 1, secretHash: b64urlEncode(await sha256(secret)), createdAt: isoNoMs(now), alerts: null, night: null, lastSentAt: null, failingSince: null, tests: null, changes: null };
    await writeDevice(kv, id, rec);
    await writeIndex(kv, { v: 1, devices: [...devices, { id, day }] });
    deps.log(JSON.stringify({ route: 'devices', created: true }));
    return c.json({ deviceId: id, deviceSecret: secret }, 201, noStore);
  });

  app.put('/v1/devices/:id/alerts', async (c) => {
    const auth = await authorised(c);
    if (!auth) return unauthorized(c);
    if (!/^application\/json(;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'unsupported media type' }, 415, noStore);
    const raw = await readCapped(c.req.raw, ALERTS_MAX_BODY);
    if (raw === null) return c.json({ error: 'request too large' }, 413, noStore);
    let parsed: ReturnType<typeof alertsBody.safeParse>;
    try {
      parsed = alertsBody.safeParse(JSON.parse(raw));
    } catch {
      return c.json({ error: 'invalid alert settings' }, 400, noStore);
    }
    // 65 bytes starting 0x04 is not enough: the point must be on P-256, or every encryption for it would throw.
    if (!parsed.success || !(await isValidP256(parsed.data.subscription.keys.p256dh))) return c.json({ error: 'invalid alert settings' }, 400, noStore);
    const { subscription: { endpoint, keys }, kpThreshold, quietHours, nightlyCap } = parsed.data;
    const prefs: AlertPrefs = { subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, kpThreshold, quietHours, nightlyCap };
    const kv = c.env.AURORA_KV;
    const now = deps.now();
    const day = utcDay(now);
    const { id, rec } = auth;
    // The app re-syncs on every open: unchanged settings cost no write, except a weekly TTL refresh.
    const same = JSON.stringify(rec.alerts) === JSON.stringify(prefs);
    if (!same && used(rec.changes, day) >= CHANGES_PER_DAY) return c.json({ error: 'too many changes today' }, 429, { ...noStore, 'Retry-After': '3600' });
    const stale = now.getTime() - Date.parse(rec.lastSeenAt ?? rec.createdAt) >= REFRESH_AFTER_MS;
    if (!same || stale) {
      const resub = rec.alerts?.subscription.endpoint !== endpoint;
      await writeDevice(kv, id, { ...rec, alerts: prefs, lastSeenAt: isoNoMs(now), ...(same ? {} : { changes: bump(rec.changes, day) }), ...(resub ? { failingSince: null } : {}) });
    }
    // Heals an index entry lost to a concurrent registration (read-modify-write on an eventually consistent key).
    const idx = await readIndex(kv);
    if (!idx.devices.some((d) => d.id === id)) await writeIndex(kv, { v: 1, devices: [...idx.devices, { id, day }] });
    return c.body(null, 204, noStore);
  });

  app.get('/v1/devices/:id', async (c) => {
    const auth = await authorised(c);
    if (!auth) return unauthorized(c);
    const tick = await readTick(c.env.AURORA_KV);
    const { alerts, lastSentAt, failingSince } = auth.rec;
    const lastCheckedAt = alerts && tick ? tick.at : null;
    const healthy = !!alerts && !failingSince && lastCheckedAt !== null && deps.now().getTime() - Date.parse(lastCheckedAt) < HEALTHY_TICK_MS;
    return c.json({ lastCheckedAt, lastSentAt, healthy }, 200, noStore);
  });

  app.post('/v1/devices/:id/test', async (c) => {
    const auth = await authorised(c);
    if (!auth) return unauthorized(c);
    const { id, rec } = auth;
    if (!rec.alerts) return c.json({ error: 'alerts not set up' }, 409, noStore);
    const now = deps.now();
    const day = utcDay(now);
    if (used(rec.tests, day) >= TESTS_PER_DAY) return c.json({ error: 'too many tests today' }, 429, { ...noStore, 'Retry-After': '3600' });
    const pusher = pusherFor(c.env, deps);
    if (!pusher || !(await pusher.ready())) return c.json({ error: 'push unavailable' }, 503, noStore);
    const app = c.env.APP_URL ?? new URL(c.req.url).origin;
    const outcome = await pusher.send({
      endpoint: rec.alerts.subscription.endpoint, keys: rec.alerts.subscription.keys,
      payload: notificationPayload({ title: 'Aurora: test alert', body: 'Alerts work on this device. Real alerts are about activity only; open Aurora to check clouds.', navigate: `${app}/`, tag: 'aurora-test', kind: 'test', night: null }),
      ttlSeconds: 600, topic: 'test', urgency: 'normal',
    });
    // One write whatever happened: the test is counted even if it failed.
    await writeDevice(c.env.AURORA_KV, id, {
      ...rec, tests: bump(rec.tests, day), lastSeenAt: isoNoMs(now),
      ...(outcome === 'gone' ? { alerts: null, failingSince: null } : outcome === 'sent' ? { failingSince: null, lastOkAt: isoNoMs(now) } : rec.failingSince ? {} : { failingSince: isoNoMs(now) }),
    });
    deps.log(JSON.stringify({ route: 'devices/test', outcome }));
    if (outcome === 'gone') return c.json({ error: 'subscription expired' }, 410, noStore);
    if (outcome === 'failed') return c.json({ error: 'push failed' }, 502, noStore);
    return c.body(null, 202, noStore);
  });

  app.delete('/v1/devices/:id', async (c) => {
    const auth = await authorised(c);
    if (!auth) return unauthorized(c);
    const kv = c.env.AURORA_KV;
    await kv.delete(deviceKey(auth.id));
    const idx = await readIndex(kv);
    if (idx.devices.some((d) => d.id === auth.id)) await writeIndex(kv, { v: 1, devices: idx.devices.filter((d) => d.id !== auth.id) });
    return c.body(null, 204, noStore);
  });
}
