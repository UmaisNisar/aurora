import { describe, expect, it } from 'vitest';
import { encodeSnapshot, type RawSnapshot } from '../../../packages/bundle/src/snapshot-codec.ts';
import {
  KP_MARGIN, MAX_PUSHES_PER_TICK, TICK_HEARTBEAT_MS, TICK_KEY, activityTonight, alertText, decide, inQuietHours, notificationPayload, readTick, runAlertTick, tonight,
} from './alerts.ts';
import { INDEX_KEY, deviceKey, readDevice, type AlertPrefs, type DeviceRecord, type NightState } from './device-store.ts';
import { FakeKv } from './test-helpers.ts';
import { b64urlEncode, createPusher, type PushMessage, type PushOutcome, type Pusher } from './webpush.ts';

const H = 3_600_000;
const ms = (iso: string) => Date.parse(iso);

describe('tonight (Toronto dark hours 21:00–05:00, evaluated from noon)', () => {
  it('names the evening date and gives the dark hours in UTC, across midnight and DST', () => {
    expect(tonight(ms('2026-12-03T18:00:00Z'))).toEqual({ key: '2026-12-03', start: ms('2026-12-04T02:00:00Z'), end: ms('2026-12-04T10:00:00Z') });
    expect(tonight(ms('2026-12-04T08:59:00Z'))!.key).toBe('2026-12-03'); // 03:59 EST: still last night
    expect(tonight(ms('2026-12-04T10:00:00Z'))).toBeNull(); // 05:00 EST: night over
    expect(tonight(ms('2026-12-04T16:59:00Z'))).toBeNull(); // 11:59 EST
    expect(tonight(ms('2026-07-01T16:00:00Z'))).toEqual({ key: '2026-07-01', start: ms('2026-07-02T01:00:00Z'), end: ms('2026-07-02T09:00:00Z') }); // EDT
    // DST ends 2026-11-01 02:00 EDT: the night starts at 21:00 EDT and ends at 05:00 EST.
    expect(tonight(ms('2026-10-31T20:00:00Z'))).toEqual({ key: '2026-10-31', start: ms('2026-11-01T01:00:00Z'), end: ms('2026-11-01T10:00:00Z') });
  });

  it('applies quiet hours in the device time zone, wrapping midnight', () => {
    const q = { start: '23:00', end: '06:30', timeZone: 'America/Toronto' };
    expect(inQuietHours(q, ms('2026-12-04T03:59:00Z'))).toBe(false); // 22:59
    expect(inQuietHours(q, ms('2026-12-04T04:00:00Z'))).toBe(true); // 23:00
    expect(inQuietHours(q, ms('2026-12-04T11:29:00Z'))).toBe(true); // 06:29
    expect(inQuietHours(q, ms('2026-12-04T11:30:00Z'))).toBe(false);
    expect(inQuietHours({ start: '01:00', end: '02:00', timeZone: 'Europe/London' }, ms('2026-12-04T01:30:00Z'))).toBe(true);
    expect(inQuietHours(null, 0)).toBe(false);
  });
});

// ─── A space snapshot with a Kp forecast JSON and 3-day text ─────────────────────────────────

type Row = [time: string, kp: number, kind: 'observed' | 'estimated' | 'predicted'];
const kpJson = (rows: Row[]) => JSON.stringify(rows.map(([t, kp, observed]) => ({ time_tag: t.replace('Z', ''), kp, observed, noaa_scale: null })));
/** A 3-day text in SWPC's layout for 2026-12-03..05 with `kp` for every block, issued at `issued` (e.g. "2026 Dec 03 1230 UTC"). */
function threeDay(issued: string, kp: (day: number, hour: number) => number): string {
  const rows = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => `${String(h).padStart(2, '0')}-${String(h + 3).padStart(2, '0')}UT       ${[0, 1, 2].map((d) => kp(d, h).toFixed(2)).join('         ')}`);
  return `:Product: 3-Day Forecast\n:Issued: ${issued}\n\nNOAA Kp index breakdown Dec 03-Dec 05 2026\n\n             Dec 03       Dec 04       Dec 05\n${rows.join('\n')}\n`;
}
function space(o: { rows: Row[]; retrievedAt: string; text?: string; textAt?: string }): RawSnapshot {
  const te = new TextEncoder();
  const entry = (key: string, body: string, retrievedAt: string) => ({ key, url: `https://swpc.test/${key}`, requestBody: null, status: 200, retrievedAt, headers: {}, body: te.encode(body) });
  return {
    section: 'space', fetchedAt: o.retrievedAt, failures: [],
    entries: [entry('swpc-kp-forecast', kpJson(o.rows), o.retrievedAt), ...(o.text ? [entry('swpc-3day', o.text, o.textAt ?? o.retrievedAt)] : [])],
  };
}
/** Tonight (2026-12-03 evening) is 02:00–10:00Z on Dec 4: blocks 00Z (overlaps 02–03), 03Z, 06Z, 09Z. */
const NIGHT_ROWS: Row[] = [
  ['2026-12-03T18:00:00Z', 7, 'predicted'], // ends before dark: ignored
  ['2026-12-04T00:00:00Z', 3, 'predicted'],
  ['2026-12-04T03:00:00Z', 5.33, 'predicted'],
  ['2026-12-04T06:00:00Z', 4, 'predicted'],
  ['2026-12-04T09:00:00Z', 2, 'predicted'],
  ['2026-12-04T12:00:00Z', 8, 'predicted'], // after dark: ignored
];
const EVENING = ms('2026-12-03T22:00:00Z'); // 17:00 EST
const T = tonight(EVENING)!;

describe('activityTonight', () => {
  it('takes the forecast maximum over the blocks that overlap what is left of the dark hours', () => {
    expect(activityTonight(space({ rows: NIGHT_ROWS, retrievedAt: '2026-12-03T21:55:00Z' }), T, EVENING)).toMatchObject({ value: 5.33, source: 'forecast', observed: null });
    // At 04:30 EST (09:30Z) only the 09Z block is left.
    const late = ms('2026-12-04T09:30:00Z');
    expect(activityTonight(space({ rows: NIGHT_ROWS, retrievedAt: '2026-12-04T09:25:00Z' }), T, late).forecastMax).toBe(2);
  });

  it('never uses a forecast past 24 h, nor an observation from a feed older than 30 min or outside the dark hours', () => {
    expect(activityTonight(space({ rows: NIGHT_ROWS, retrievedAt: '2026-12-02T21:59:00Z' }), T, EVENING).value).toBeNull();
    const rows: Row[] = [...NIGHT_ROWS, ['2026-12-04T03:00:00Z', 6.67, 'estimated'] as Row].filter((r) => !(r[0] === '2026-12-04T03:00:00Z' && r[2] === 'predicted'));
    const at = ms('2026-12-04T04:00:00Z'); // 23:00 EST
    // SWPC's "estimated" row is labelled an estimate, never observed; an "observed" row is observed.
    expect(activityTonight(space({ rows, retrievedAt: '2026-12-04T03:55:00Z' }), T, at)).toMatchObject({ value: 6.67, source: 'estimated', observed: 6.67, forecastMax: 4 });
    const obs = rows.map((r): Row => (r[2] === 'estimated' ? [r[0], r[1], 'observed'] : r));
    expect(activityTonight(space({ rows: obs, retrievedAt: '2026-12-04T03:55:00Z' }), T, at).source).toBe('observed');
    expect(activityTonight(space({ rows, retrievedAt: '2026-12-04T03:29:00Z' }), T, at)).toMatchObject({ observed: null, value: 4 });
    expect(activityTonight(space({ rows: [['2026-12-03T21:00:00Z', 6, 'estimated']], retrievedAt: '2026-12-03T21:55:00Z' }), T, EVENING).value).toBeNull(); // 17:00: not dark
    expect(activityTonight(null, T, EVENING).value).toBeNull();
  });

  it('fills blocks the JSON omits from the 3-day text only when that text may date the JSON', () => {
    const rows = NIGHT_ROWS.filter((r) => r[0] !== '2026-12-04T03:00:00Z');
    // Agrees with every predicted JSON value, and has 6.33 for the 03Z block the JSON lacks.
    const grid = (d: number, h: number) => (d === 1 && h === 3 ? 6.33 : d === 1 && h === 0 ? 3 : d === 1 && h === 6 ? 4 : d === 1 && h === 9 ? 2 : d === 1 && h === 12 ? 8 : d === 0 && h === 18 ? 7 : 1);
    const text = threeDay('2026 Dec 03 1230 UTC', grid);
    expect(activityTonight(space({ rows, retrievedAt: '2026-12-03T21:55:00Z', text }), T, EVENING).value).toBe(6.33);
    // The same grid issued after the JSON was retrieved cannot describe it, so its extra block is not used.
    const later = threeDay('2026 Dec 03 2230 UTC', grid);
    expect(activityTonight(space({ rows, retrievedAt: '2026-12-03T21:55:00Z', text: later }), T, EVENING).value).toBe(4);
    // A text that disagrees with the JSON is not used either.
    const other = threeDay('2026 Dec 03 1230 UTC', () => 6.33);
    expect(activityTonight(space({ rows, retrievedAt: '2026-12-03T21:55:00Z', text: other }), T, EVENING).value).toBe(4);
  });
});

// ─── The rule ───────────────────────────────────────────────────────────────────────────────

const prefs = (o: Partial<AlertPrefs> = {}): AlertPrefs => ({
  subscription: { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }, kpThreshold: 4.67, quietHours: null, nightlyCap: 3, ...o,
});
const fresh: NightState = { key: '2026-12-03', highest: null, sent: 0, open: false };
const f = (value: number | null) => ({ value, source: value === null ? null : ('forecast' as const) });

describe('decide (alerts-a1)', () => {
  it('fires only at threshold + 0.33, outside quiet hours, under the cap; stale data never fires', () => {
    expect(KP_MARGIN).toBe(0.33);
    expect(decide(prefs(), fresh, f(4.67), null, false)).toBeNull(); // at threshold, not above the margin
    expect(decide(prefs(), fresh, f(5), null, false)).toEqual({ kind: 'alert', level: 5, upgrade: false, source: 'forecast' });
    expect(decide(prefs(), fresh, f(5), null, true)).toBeNull();
    expect(decide(prefs({ nightlyCap: 1 }), { ...fresh, sent: 1 }, f(9), null, false)).toBeNull();
    expect(decide(prefs(), fresh, f(null), null, false)).toBeNull();
  });

  it('upgrades only above the highest level already alerted tonight', () => {
    const after = { ...fresh, highest: 5, sent: 1, open: true };
    expect(decide(prefs(), after, f(5), null, false)).toBeNull();
    expect(decide(prefs(), after, f(4.67), null, false)).toBeNull();
    expect(decide(prefs(), after, f(5.33), null, false)).toEqual({ kind: 'alert', level: 5.33, upgrade: true, source: 'forecast' });
  });

  it('sends one eased-off notice per alert after two consecutive ticks below threshold − 0.33', () => {
    const open = { ...fresh, highest: 5, sent: 1, open: true };
    // threshold 4.67 − 0.33 = 4.34: SWPC's 4.33 ("4+") is below it, 4.67 is not.
    expect(decide(prefs(), open, f(4.67), 4.67, false)).toBeNull();
    expect(decide(prefs(), open, f(4.34), 4.34, false)).toBeNull();
    expect(decide(prefs(), open, f(4.33), 4.33, false)).toEqual({ kind: 'eased' });
    expect(decide(prefs(), open, f(3.67), 5, false)).toBeNull(); // first tick below
    expect(decide(prefs(), open, f(3.67), null, false)).toBeNull(); // previous tick unknown
    expect(decide(prefs(), open, f(3.67), 4.67, false)).toBeNull(); // previous tick not below
    expect(decide(prefs(), open, f(3.67), 3.67, false)).toEqual({ kind: 'eased' });
    expect(decide(prefs(), { ...open, open: false }, f(3.67), 3.67, false)).toBeNull(); // already eased
    expect(decide(prefs({ nightlyCap: 1 }), open, f(3.67), 3.67, false)).toBeNull(); // the cap includes eased notices
  });

  it('says it is activity only, in a declarative payload under 4 KB', () => {
    expect(alertText({ kind: 'alert', level: 5, upgrade: false, source: 'forecast' }).body).toBe('Activity is forecast to reach your threshold tonight. Open Aurora to check clouds.');
    const est = alertText({ kind: 'alert', level: 6.67, upgrade: false, source: 'estimated' });
    expect(est).toEqual({ title: 'Aurora: Kp 6.7 (SWPC estimate)', body: 'SWPC estimates activity has reached your threshold. Open Aurora to check clouds.' });
    expect(`${est.title} ${est.body}`).not.toMatch(/observed/i);
    for (const d of [{ kind: 'alert', level: 6, upgrade: true, source: 'forecast' }, { kind: 'alert', level: 6, upgrade: false, source: 'observed' }, { kind: 'eased' }] as const) {
      expect(alertText(d).body).toMatch(/Activity/);
    }
    const p = JSON.parse(notificationPayload({ title: 't', body: 'b', navigate: 'https://a.example/', tag: 'aurora-2026-12-03', kind: 'alert', night: '2026-12-03' }));
    expect(p).toMatchObject({ web_push: 8030, notification: { title: 't', body: 'b', navigate: 'https://a.example/', tag: 'aurora-2026-12-03' }, title: 't', body: 'b', navigate: 'https://a.example/', tag: 'aurora-2026-12-03', kind: 'alert' });
  });
});

// ─── The tick ───────────────────────────────────────────────────────────────────────────────

function fakePusher(answer: (m: PushMessage) => PushOutcome = () => 'sent', ready = true): Pusher & { sent: PushMessage[] } {
  const sent: PushMessage[] = [];
  return { sent, ready: async () => ready, send: async (m) => (sent.push(m), answer(m)) };
}

async function world(n: number, o: { rows?: Row[]; retrievedAt?: string; prefs?: Partial<AlertPrefs>; rec?: (i: number) => Partial<DeviceRecord> } = {}) {
  const kv = new FakeKv();
  await kv.put('snap:space', encodeSnapshot(space({ rows: o.rows ?? NIGHT_ROWS, retrievedAt: o.retrievedAt ?? '2026-12-03T21:55:00Z' })));
  const ids = Array.from({ length: n }, (_, i) => `dev${String(i).padStart(19, '0')}`);
  for (const [i, id] of ids.entries()) {
    const rec: DeviceRecord = { v: 1, secretHash: 'h', createdAt: '2026-12-03T12:00:00Z', alerts: prefs({ subscription: { endpoint: `https://web.push.apple.com/${id}`, keys: { p256dh: 'p', auth: 'a' } }, ...o.prefs }), night: null, lastSentAt: null, failingSince: null, tests: null, changes: null, ...o.rec?.(i) };
    await kv.put(deviceKey(id), JSON.stringify(rec));
  }
  await kv.put(INDEX_KEY, JSON.stringify({ v: 1, devices: ids.map((id) => ({ id, day: '2026-12-01' })) }));
  kv.ops.put = 0;
  const logs: string[] = [];
  const deps = { now: () => new Date(EVENING), log: (l: string) => logs.push(l) };
  return { kv, ids, logs, tick: (at: number, p: Pusher | null) => runAlertTick(kv, deps, new Date(at), p, 'https://aurora.example') };
}

describe('runAlertTick', () => {
  it('pushes once per device, records the night, and does not repeat on the next tick', async () => {
    const w = await world(2);
    const p = fakePusher();
    await w.tick(EVENING, p);
    expect(p.sent.map((m) => m.endpoint)).toEqual(w.ids.map((id) => `https://web.push.apple.com/${id}`));
    expect(p.sent[0]).toMatchObject({ topic: 'night-2026-12-03', urgency: 'high', ttlSeconds: (T.end - EVENING) / 1000 });
    expect(JSON.parse(p.sent[0]!.payload)).toMatchObject({ web_push: 8030, notification: { navigate: 'https://aurora.example/', tag: 'aurora-2026-12-03' } });
    expect((await readDevice(w.kv, w.ids[0]!))!).toMatchObject({ night: { key: '2026-12-03', highest: 5.33, sent: 1, open: true }, lastSentAt: '2026-12-03T22:00:00Z' });
    expect(w.kv.ops.put).toBe(3); // two devices + the tick key
    await w.tick(EVENING + 600_000, p);
    expect(p.sent).toHaveLength(2);
    expect(w.kv.ops.put).toBe(3); // same value, heartbeat not due: no write at all
    await w.tick(EVENING + TICK_HEARTBEAT_MS, p);
    expect(w.kv.ops.put).toBe(4); // heartbeat
    expect((await readTick(w.kv))!).toMatchObject({ at: '2026-12-03T22:30:00Z', night: '2026-12-03', kp: 5.33, src: 'forecast' });
  });

  it(`sends at most ${MAX_PUSHES_PER_TICK} pushes per run and spills the rest to the next tick`, async () => {
    const w = await world(MAX_PUSHES_PER_TICK + 3);
    const p = fakePusher();
    await w.tick(EVENING, p);
    expect(p.sent).toHaveLength(MAX_PUSHES_PER_TICK);
    expect(JSON.parse(w.logs.at(-1)!)).toMatchObject({ sent: MAX_PUSHES_PER_TICK, spilled: 3 });
    await w.tick(EVENING + 600_000, p);
    expect(new Set(p.sent.map((m) => m.endpoint)).size).toBe(MAX_PUSHES_PER_TICK + 3);
  });

  it('deletes a subscription the push service says is gone; a failing device backs off exponentially with no write per failure', async () => {
    const w = await world(2);
    await w.tick(EVENING, fakePusher((m) => (m.endpoint.endsWith(w.ids[0]!) ? 'gone' : 'failed')));
    expect((await readDevice(w.kv, w.ids[0]!))!.alerts).toBeNull();
    expect((await readDevice(w.kv, w.ids[1]!))!).toMatchObject({ failingSince: '2026-12-03T22:00:00Z', night: null });
    const stored = await w.kv.get(deviceKey(w.ids[1]!));
    const p = fakePusher(() => 'failed');
    const tried: number[] = [];
    for (let n = 1; n <= 9; n++) {
      const before = p.sent.length;
      await w.tick(EVENING + n * 600_000, p);
      if (p.sent.length > before) tried.push(n);
    }
    expect(tried).toEqual([2, 4, 8]); // skips 1, 1, 3 ticks; the gone device is never pushed again
    expect(await w.kv.get(deviceKey(w.ids[1]!))).toBe(stored); // no write per failure
    await w.tick(EVENING + 16 * 600_000, fakePusher());
    expect((await readDevice(w.kv, w.ids[1]!))!).toMatchObject({ failingSince: null, lastOkAt: '2026-12-04T00:40:00Z' });
  });

  it('one bad device never stops the others or the tick record (reviewer scenario: bad device first of 3)', async () => {
    const good = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
    const bytes = Uint8Array.from(atob(good.p256dh.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
    bytes[64] = bytes[64]! ^ 1; // still 65 bytes starting 0x04, no longer on P-256
    const offCurve = b64urlEncode(bytes);
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const cfg = { publicKey: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)), privateKey: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), subject: 'https://a.example' };
    const posted: string[] = [];
    const real = () => createPusher(cfg, async (url) => (posted.push(url), new Response(null, { status: 201 })), () => 1_800_000_000);
    // EVENING's rotation starts at index floor(EVENING / 10 min) % 3; put the bad device there.
    const first = Math.floor(EVENING / 600_000) % 3;
    const w = await world(3, { rec: (i) => ({ alerts: prefs({ subscription: { endpoint: `https://web.push.apple.com/d${i}`, keys: i === first ? { ...good, p256dh: offCurve } : good } }) }) });
    await w.tick(EVENING, real());
    expect(posted.sort()).toEqual([0, 1, 2].filter((i) => i !== first).map((i) => `https://web.push.apple.com/d${i}`));
    expect((await readTick(w.kv))!.at).toBe('2026-12-03T22:00:00Z');
    expect(JSON.parse(w.logs.at(-1)!)).toMatchObject({ sent: 2, failed: 1 });
    // An unexpected throw (here an invalid stored time zone) is caught per device too.
    const z = await world(3, { rec: (i) => (i === first ? { alerts: prefs({ quietHours: { start: '01:00', end: '02:00', timeZone: 'Mars/Olympus' } }) } : {}) });
    await z.tick(EVENING, fakePusher());
    expect(JSON.parse(z.logs.at(-1)!)).toMatchObject({ sent: 2, errors: 1 });
    expect(await readTick(z.kv)).not.toBeNull();
  });

  it('puts failing devices last in the push budget, and evicts devices that failed or never worked for 48 h', async () => {
    const long = '2026-12-01T21:00:00Z';
    const w = await world(MAX_PUSHES_PER_TICK + 2, { rec: (i) => (i < 2 ? { failingSince: '2026-12-03T21:20:00Z' } : {}) }); // 4 ticks ago: backoff allows
    const p = fakePusher();
    await w.tick(EVENING, p);
    expect(p.sent.map((m) => m.endpoint).sort()).toEqual(w.ids.slice(2).map((id) => `https://web.push.apple.com/${id}`).sort());
    const e = await world(3, { rec: (i) => [{ failingSince: long, lastOkAt: long }, { createdAt: long }, { createdAt: long, lastOkAt: long }][i]! });
    await e.tick(EVENING, fakePusher());
    expect(e.kv.data.has(deviceKey(e.ids[0]!))).toBe(false);
    expect(e.kv.data.has(deviceKey(e.ids[1]!))).toBe(false);
    expect(JSON.parse((await e.kv.get(INDEX_KEY))!).devices.map((d: { id: string }) => d.id)).toEqual([e.ids[2]]);
  });

  it('never fires on stale data, and reads no device when there is nothing to alert on', async () => {
    const w = await world(2, { retrievedAt: '2026-12-02T21:00:00Z' });
    const p = fakePusher();
    await w.tick(EVENING, p);
    expect(p.sent).toHaveLength(0);
    expect(w.kv.ops.get).toBe(1); // the tick key only (the snapshot is a getWithMetadata)
    expect((await readTick(w.kv))!.kp).toBeNull();
    const morning = await world(1);
    await morning.tick(ms('2026-12-04T13:00:00Z'), p); // 08:00 EST: no night
    expect(morning.kv.ops.getMeta).toBe(0);
  });

  it('eases off once after two low ticks, using the value the previous tick recorded; the notice counts in the cap', async () => {
    const low: Row[] = NIGHT_ROWS.map(([t, , k]) => [t, 2, k]);
    const w = await world(1, { prefs: { nightlyCap: 2 } });
    const p = fakePusher();
    await w.tick(EVENING, p); // alert at 5.33
    await w.kv.put('snap:space', encodeSnapshot(space({ rows: low, retrievedAt: '2026-12-03T22:05:00Z' })));
    await w.tick(EVENING + 600_000, p); // first low tick
    expect(p.sent).toHaveLength(1);
    await w.tick(EVENING + 1_200_000, p); // second low tick
    expect(p.sent).toHaveLength(2);
    expect(JSON.parse(p.sent[1]!.payload)).toMatchObject({ kind: 'eased' });
    await w.tick(EVENING + 1_800_000, p);
    expect(p.sent).toHaveLength(2);
    // A new high (above tonight's 5.33) would upgrade, but the cap of 2 is used up by the alert and the notice.
    await w.kv.put('snap:space', encodeSnapshot(space({ rows: NIGHT_ROWS.map(([t, , k]) => [t, 7, k]), retrievedAt: '2026-12-03T22:35:00Z' })));
    await w.tick(EVENING + 2_400_000, p);
    expect(p.sent).toHaveLength(2);
    expect((await readDevice(w.kv, w.ids[0]!))!.night).toEqual({ key: '2026-12-03', highest: 5.33, sent: 2, open: false });
  });

  it('pushes nothing without a VAPID configuration, and says so', async () => {
    const w = await world(1);
    await w.tick(EVENING, null);
    expect(w.logs.some((l) => l.includes('push not configured'))).toBe(true);
    expect((await readDevice(w.kv, w.ids[0]!))!.night).toBeNull();
    expect(w.kv.data.has(TICK_KEY)).toBe(true);
  });

  it('starts a new night with a fresh cap and highest level', async () => {
    const w = await world(1, { prefs: { nightlyCap: 1 } });
    const p = fakePusher();
    await w.tick(EVENING, p);
    const next = ms('2026-12-04T22:00:00Z');
    await w.kv.put('snap:space', encodeSnapshot(space({ rows: NIGHT_ROWS.map(([t, kp, k]) => [new Date(ms(t) + 24 * H).toISOString().replace('.000', ''), kp, k]), retrievedAt: '2026-12-04T21:55:00Z' })));
    await w.tick(next, p);
    expect(p.sent.map((m) => m.topic)).toEqual(['night-2026-12-03', 'night-2026-12-04']);
  });
});
