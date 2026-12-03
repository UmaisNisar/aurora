// CPU microbenchmark for the alert tick, in Node (WebCrypto via OpenSSL; Workers use BoringSSL, so treat these as
// estimates, and confirm with `wrangler tail` cpuTime after deploy).
//   npx tsx apps/worker/scripts/bench-alerts.ts
// Windows' process.cpuUsage ticks in ~15.6 ms steps, so every figure is an average over many iterations.
import { readFileSync } from 'node:fs';
import { decodeSnapshot, encodeSnapshot, toRawSnapshot } from '../../../packages/bundle/src/snapshot-codec.ts';
import { MAX_PUSHES_PER_TICK, activityTonight, runAlertTick, tonight } from '../src/alerts.ts';
import { INDEX_KEY, deviceKey, type DeviceRecord } from '../src/device-store.ts';
import { readStored } from '../src/scheduled.ts';
import { FakeKv } from '../src/test-helpers.ts';
import { b64urlEncode, createPusher } from '../src/webpush.ts';

async function bench(name: string, n: number, fn: () => Promise<unknown> | unknown) {
  for (let i = 0; i < Math.min(20, n); i++) await fn(); // warm up
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  for (let i = 0; i < n; i++) await fn();
  const wall = (performance.now() - t0) / n;
  const c = process.cpuUsage(c0);
  console.log(`${name.padEnd(52)} cpu ${((c.user + c.system) / 1000 / n).toFixed(3)} ms   wall ${wall.toFixed(3)} ms   (n=${n})`);
}

// The real stored space section (data/live, captured by the deployed cron), re-framed as KV holds it.
const legacy = decodeSnapshot(readFileSync(new URL('../../../data/live/snapshot-space.json', import.meta.url)), 'space')!;
const framed = encodeSnapshot(toRawSnapshot(legacy));
const kpAt = Date.parse(legacy.entries.find((e) => e.key === 'swpc-kp-forecast')!.retrievedAt);
const at = kpAt + 5 * 60_000;
const night = tonight(at) ?? tonight(at + 12 * 3_600_000)!;
console.log(`space snapshot ${framed.byteLength} bytes; tonight ${night.key}; value ${JSON.stringify(activityTonight(readStored(framed, 'space'), night, at))}`);

await bench('readStored + activityTonight (decode 2 bodies)', 2000, () => activityTonight(readStored(framed, 'space'), night, at));

const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
const cfg = {
  publicKey: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)),
  privateKey: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
  subject: 'https://aurora.example',
};
const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
const keys = { p256dh: b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer)), auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))) };
let pushes = 0;
const ok = async () => (pushes++, new Response(null, { status: 201 }));
const msg = { endpoint: 'https://web.push.apple.com/x', keys, payload: '{"web_push":8030,"notification":{"title":"Aurora: Kp 5.3 forecast tonight","body":"Activity is forecast to reach your threshold tonight. Open Aurora to check clouds.","navigate":"https://aurora.example/","tag":"aurora-2026-12-03"}}', ttlSeconds: 600, topic: 't', urgency: 'high' as const };

await bench('first push of an isolate (key import + JWT + encrypt)', 300, async () => createPusher(cfg, ok, () => 1e9).send(msg));
const pusher = createPusher(cfg, ok, () => 1e9);
await bench('each further push (JWT reused: ECDH, HKDF, AES-GCM)', 1000, () => pusher.send(msg));

const kv = new FakeKv();
await kv.put('snap:space', framed);
const ids = Array.from({ length: 10 }, (_, i) => `dev${String(i).padStart(19, '0')}`);
const rec = (id: string): DeviceRecord => ({ v: 1, secretHash: 'h', createdAt: '2026-12-01T00:00:00Z', alerts: { subscription: { endpoint: `https://web.push.apple.com/${id}`, keys }, kpThreshold: 0, quietHours: { start: '12:00', end: '13:00', timeZone: 'America/Toronto' }, nightlyCap: 3 }, night: null, lastSentAt: null, failingDay: null, tests: null, changes: null });
await kv.put(INDEX_KEY, JSON.stringify({ v: 1, devices: ids.map((id) => ({ id, day: '2026-12-01' })) }));
const reset = async () => { for (const id of ids) await kv.put(deviceKey(id), JSON.stringify(rec(id))); };
const deps = { now: () => new Date(at), log: () => {} };
const dark = Math.max(at, night.start) + 60_000;
await bench('tick, 10 devices, nothing to send', 300, async () => { await runAlertTick(kv, deps, new Date(dark), createPusher(cfg, ok, () => 1e9), 'https://a'); });
await bench(`tick, 10 devices, ${MAX_PUSHES_PER_TICK} pushes (the cap) + reset writes`, 100, async () => { await reset(); await runAlertTick(kv, deps, new Date(dark), createPusher(cfg, ok, () => 1e9), 'https://a'); });
await bench('  of which: resetting 10 fake device records', 100, reset);
pushes = 0;
await reset();
await runAlertTick(kv, deps, new Date(dark), createPusher(cfg, ok, () => 1e9), 'https://a');
console.log(`check: one capped tick sent ${pushes} pushes`);
