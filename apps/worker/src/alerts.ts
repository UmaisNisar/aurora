// Activity-only alerts (policy alerts-a1, FORECASTING_METHODOLOGY §10.3). The full-engine alert loop cannot run on
// Workers Free (the bundle build alone is ~120 ms of CPU against 10 ms), so the server watches activity only: SWPC's
// Kp for tonight against a Kp threshold the phone computed. Clouds, darkness and the moon are never checked here, and
// every notification says so.
import { parseSwpcKpForecast, parseSwpcThreeDay, type RawResponse } from '../../../packages/providers/src/index.ts';
import type { RawSnapshot, RawSnapshotEntry } from '../../../packages/bundle/src/snapshot-codec.ts';
import { mergeSwpcKp } from '../../../packages/bundle/src/swpc-kp.ts';
import {
  afterFailure, backoffAllows, deviceKey, evictable, readDevice, readIndex, writeDevice, writeIndex, type AlertPrefs, type DeviceRecord, type NightState,
} from './device-store.ts';
import { readStored } from './scheduled.ts';
import { isoNoMs, snapKey, type Deps, type Kv } from './types.ts';
import type { Pusher } from './webpush.ts';

export const ALERT_POLICY_VERSION = 'alerts-a1';
/** §10.3's 5-point margin, translated to Kp: one third of a Kp unit above the threshold to fire, below it to ease. */
export const KP_MARGIN = 0.33;
const KP_STEP = 1 / 3;
/** SWPC rounds thirds to 0.33/0.67, so compare with a little slack. */
const EPS = 0.005;
const HOUR = 3_600_000;
/** Dark hours of the night in Toronto local time; alerts for tonight are evaluated from noon. */
export const NIGHT = { timeZone: 'America/Toronto', startHour: 21, endHour: 5, evaluateFromHour: 12 } as const;
/** Methodology §11.2: SWPC Kp forecast unusable past 24 h; an observation is "now" only while the feed is ≤ 30 min old. */
export const FORECAST_HARD_MS = 24 * HOUR;
export const OBSERVED_HARD_MS = 30 * 60_000;
/** The latest observed/estimated Kp counts only if its 3-h block started within this (the current or previous block). */
const OBSERVED_BLOCK_MAX_AGE_MS = 6 * HOUR;
/**
 * Pushes per invocation. Measured in Node's WebCrypto (apps/worker/scripts/bench-alerts.ts, 2026-12-03, CPU per op):
 * a push ≈ 0.30–0.41 ms (ECDH key pair, ECDH, 3 HKDF, AES-GCM; the VAPID JWT is reused per push service), the first
 * of an isolate ≈ 0.47–0.67 ms (key import + JWT); a tick with 10 devices and nothing to send ≈ 0.15–0.26 ms; with 8
 * pushes 4.2–4.7 ms, too close to Workers Free's 10 ms beside the 4–6 ms floor every invocation shows
 * (environment/cloudflare-workers-cpu.md). So 4: 1.9–2.4 ms in 4 of 5 runs (one noisy run 3.9). Devices past the cap spill to the next tick
 * (10 min later; with MAX_DEVICES 10 the last waits ≤ 20 min), and the order rotates each tick so none is always last.
 * Not yet measured on Cloudflare: check `wrangler tail` cpuTime on the first nights with alerts.
 */
export const MAX_PUSHES_PER_TICK = 4;
export const TICK_KEY = 'alerts:tick';
/** The tick key is rewritten when tonight's value changes, else at most this often (a heartbeat for "last checked"). */
export const TICK_HEARTBEAT_MS = 30 * 60_000;
/** GET /v1/devices/:id calls alerts healthy while the last recorded tick is younger than this. */
export const HEALTHY_TICK_MS = 45 * 60_000;

// ─── Tonight in Toronto ─────────────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    if (formatters.size > 64) formatters.clear();
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Wall-clock parts of `ms` in `timeZone`. */
export function localParts(ms: number, timeZone: string): { y: number; m: number; d: number; h: number; min: number } {
  const p: Record<string, number> = {};
  for (const x of formatter(timeZone).formatToParts(ms)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour! % 24, min: p.minute! };
}

/** The UTC instant of a Toronto wall-clock hour (two passes, so it holds across a DST change). */
function torontoToUtc(y: number, m: number, d: number, h: number): number {
  const guess = Date.UTC(y, m - 1, d, h);
  const offset = (ms: number) => { const p = localParts(ms, NIGHT.timeZone); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - Math.floor(ms / 60_000) * 60_000; };
  return guess - offset(guess - offset(guess));
}

export interface Tonight {
  /** Toronto evening date, YYYY-MM-DD: the night key. */
  key: string;
  /** Dark hours, UTC ms: 21:00 to 05:00 Toronto. */
  start: number;
  end: number;
}

/** The night alerts are about at `nowMs`: from noon Toronto until 05:00 the next morning; null between 05:00 and noon. */
export function tonight(nowMs: number): Tonight | null {
  const p = localParts(nowMs, NIGHT.timeZone);
  if (p.h >= NIGHT.endHour && p.h < NIGHT.evaluateFromHour) return null;
  const evening = new Date(Date.UTC(p.y, p.m - 1, p.d - (p.h < NIGHT.endHour ? 1 : 0)));
  const [y, m, d] = [evening.getUTCFullYear(), evening.getUTCMonth() + 1, evening.getUTCDate()];
  return { key: evening.toISOString().slice(0, 10), start: torontoToUtc(y, m, d, NIGHT.startHour), end: torontoToUtc(y, m, d + 1, NIGHT.endHour) };
}

/** True inside the device's quiet hours ([start, end) in its own time zone, wrapping midnight). */
export function inQuietHours(q: AlertPrefs['quietHours'], nowMs: number): boolean {
  if (!q) return false;
  const p = localParts(nowMs, q.timeZone);
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const [now, s, e] = [p.h * 60 + p.min, mins(q.start), mins(q.end)];
  return s < e ? now >= s && now < e : now >= s || now < e;
}

// ─── Tonight's activity from the stored space snapshot ──────────────────────────────────────

export interface Activity {
  /** max(forecast, observed) Kp for the rest of tonight's dark hours; null when nothing usable (stale or missing). */
  value: number | null;
  /** Which part set the value: the forecast, an SWPC observed Kp, or an SWPC estimated Kp (the current block). */
  source: 'forecast' | 'observed' | 'estimated' | null;
  forecastMax: number | null;
  observed: number | null;
}

const toRaw = (e: RawSnapshotEntry): RawResponse => ({ url: e.url, requestBody: e.requestBody, status: e.status, retrievedAt: e.retrievedAt, headers: e.headers, body: new TextDecoder().decode(e.body) });

/**
 * Decodes only the SWPC Kp forecast JSON and its 3-day text (merged by the builder's rule, mergeSwpcKp). The forecast
 * counts if issued (or, undated, retrieved) within 24 h: the expected maximum over the 3-h blocks that overlap what is
 * left of tonight's dark hours. The latest observed/estimated Kp counts during the dark hours only, from a feed fetched
 * within 30 min. Past those limits a part is null and can never fire an alert.
 */
export function activityTonight(snap: RawSnapshot | null, night: Tonight, nowMs: number): Activity {
  const none: Activity = { value: null, source: null, forecastMax: null, observed: null };
  const kpE = snap?.entries.find((e) => e.key === 'swpc-kp-forecast');
  if (!kpE) return none;
  const kp = parseSwpcKpForecast(toRaw(kpE));
  if (!kp.ok) return none;
  const threeE = snap!.entries.find((e) => e.key === 'swpc-3day');
  const three = threeE ? parseSwpcThreeDay(toRaw(threeE)) : null;
  const m = mergeSwpcKp(kp.value, three?.ok ? three.value : null, kpE.retrievedAt);

  let forecastMax: number | null = null;
  if (nowMs - Date.parse(m.issuedAt ?? kpE.retrievedAt) <= FORECAST_HARD_MS) {
    const from = Math.max(nowMs, night.start);
    for (const b of new Set([...m.fromJson.keys(), ...m.fromText.keys()])) {
      if (b >= night.end || b + 3 * HOUR <= from) continue;
      const v = m.fromJson.get(b) ?? m.fromText.get(b)!;
      forecastMax = forecastMax === null ? v : Math.max(forecastMax, v);
    }
  }
  let observed: number | null = null;
  let observedKind: 'observed' | 'estimated' = 'observed';
  if (nowMs >= night.start && nowMs < night.end && nowMs - Date.parse(kpE.retrievedAt) <= OBSERVED_HARD_MS) {
    const latest = kp.value.filter((r) => r.kind !== 'predicted' && Date.parse(r.time) <= nowMs).at(-1);
    if (latest && nowMs - Date.parse(latest.time) <= OBSERVED_BLOCK_MAX_AGE_MS) {
      observed = latest.kp;
      observedKind = latest.kind === 'estimated' ? 'estimated' : 'observed';
    }
  }
  const value = forecastMax === null ? observed : observed === null ? forecastMax : Math.max(forecastMax, observed);
  const source = value === null ? null : observed !== null && observed >= value ? observedKind : 'forecast';
  return { value: value === null ? null : Math.round(value * 100) / 100, source, forecastMax, observed };
}

// ─── The rule per device ────────────────────────────────────────────────────────────────────

export type Decision = { kind: 'alert'; level: number; upgrade: boolean; source: 'forecast' | 'observed' | 'estimated' } | { kind: 'eased' } | null;

/**
 * alerts-a1 for one device and tick:
 * - fire when tonight's value ≥ kpThreshold + 0.33, outside quiet hours, under the nightly cap;
 * - after that, fire again only above the highest level already alerted tonight (the next Kp third);
 * - one eased-off notice per alert, once two consecutive ticks are below kpThreshold − 0.33 (it counts in the cap);
 * - no value (stale or missing data) never fires anything.
 */
export function decide(prefs: AlertPrefs, state: NightState, act: Pick<Activity, 'value' | 'source'>, prevValue: number | null, quiet: boolean): Decision {
  const v = act.value;
  if (v === null || quiet || state.sent >= prefs.nightlyCap) return null;
  const above = v >= prefs.kpThreshold + KP_MARGIN - EPS;
  if (above && (state.highest === null || v - state.highest > KP_STEP / 2)) return { kind: 'alert', level: v, upgrade: state.highest !== null, source: act.source ?? 'forecast' };
  const low = prefs.kpThreshold - KP_MARGIN;
  if (state.open && v < low && prevValue !== null && prevValue < low) return { kind: 'eased' };
  return null;
}

/** Applies a sent notification to the night state. */
export function afterSend(state: NightState, d: NonNullable<Decision>): NightState {
  return d.kind === 'alert' ? { ...state, highest: d.level, sent: state.sent + 1, open: true } : { ...state, sent: state.sent + 1, open: false };
}

// ─── Notifications ──────────────────────────────────────────────────────────────────────────

/**
 * The declarative Web Push format (Safari/iOS 18.4+) with the same fields repeated at the top level for a service
 * worker `push` handler. `tag` makes a later notice replace an earlier one for the same night on the device.
 */
export function notificationPayload(n: { title: string; body: string; navigate: string; tag: string; kind: 'alert' | 'eased' | 'test'; night: string | null }): string {
  const notification = { title: n.title, body: n.body, navigate: n.navigate, tag: n.tag, lang: 'en-CA', dir: 'ltr' };
  const json = JSON.stringify({ web_push: 8030, notification, ...notification, kind: n.kind, night: n.night, policy: ALERT_POLICY_VERSION });
  if (new TextEncoder().encode(json).byteLength > 3000) throw new Error('push payload over 3,000 bytes'); // encrypted ≤ 4 KB
  return json;
}

const kpText = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export function alertText(d: NonNullable<Decision>): { title: string; body: string } {
  if (d.kind === 'eased') return { title: 'Aurora: activity eased off', body: 'Activity is now below your threshold tonight. Open Aurora for the full forecast.' };
  // SWPC's "estimated" Kp is a provisional value for the current block, never called observed.
  if (d.source === 'estimated') return { title: `Aurora: Kp ${kpText(d.level)} (SWPC estimate)`, body: 'SWPC estimates activity has reached your threshold. Open Aurora to check clouds.' };
  if (d.source === 'observed') return { title: `Aurora: Kp ${kpText(d.level)} observed`, body: 'Activity has reached your threshold. Open Aurora to check clouds.' };
  return d.upgrade
    ? { title: `Aurora: up to Kp ${kpText(d.level)} tonight`, body: 'Activity is forecast higher than your last alert tonight. Open Aurora to check clouds.' }
    : { title: `Aurora: Kp ${kpText(d.level)} forecast tonight`, body: 'Activity is forecast to reach your threshold tonight. Open Aurora to check clouds.' };
}

// ─── The tick ───────────────────────────────────────────────────────────────────────────────

export interface TickRecord {
  v: 1;
  at: string;
  night: string | null;
  kp: number | null;
  src: Activity['source'];
}

export async function readTick(kv: Kv): Promise<TickRecord | null> {
  try {
    const t = JSON.parse((await kv.get(TICK_KEY)) ?? 'null') as TickRecord | null;
    return t?.v === 1 ? t : null;
  } catch {
    return null;
  }
}

/**
 * The alert cron (its own trigger, minutes 2-59/10). KV per run: reads tick + space snapshot, and while tonight has a
 * usable value the index and every indexed device (≤ MAX_DEVICES). Writes: the tick key when tonight's value changes
 * or every 30 min; a device only when a notification was sent, its subscription is gone (404/410), or a failure
 * episode starts (≤ FAIL_WRITES_PER_DAY); an evicted device is deleted and the index rewritten once. No list(). The
 * daily totals are in devices.ts (KV_BUDGET).
 */
export async function runAlertTick(kv: Kv, deps: Pick<Deps, 'now' | 'log'>, at: Date, pusher: Pusher | null, appUrl: string): Promise<void> {
  const nowMs = at.getTime();
  const night = tonight(nowMs);
  const prev = await readTick(kv);
  let act: Activity = { value: null, source: null, forecastMax: null, observed: null };
  if (night) {
    const { value } = await kv.getWithMetadata(snapKey('space'), 'arrayBuffer');
    act = activityTonight(value ? readStored(new Uint8Array(value), 'space') : null, night, nowMs);
  }
  const prevValue = night && prev?.night === night.key ? prev.kp : null;
  const counts = { devices: 0, sent: 0, eased: 0, gone: 0, failed: 0, spilled: 0, errors: 0, evicted: 0 };

  if (night && act.value !== null) {
    const ids = (await readIndex(kv)).devices.map((d) => d.id);
    const start = ids.length ? Math.floor(nowMs / 600_000) % ids.length : 0;
    const rotated = [...ids.slice(start), ...ids.slice(0, start)];
    const recs = await Promise.all(rotated.map((id) => readDevice(kv, id).catch(() => null)));
    // Failing devices go last, so a dead subscription cannot take the push budget from working ones.
    const order = rotated.map((id, i) => ({ id, rec: recs[i] ?? null })).sort((x, y) => Number(!!x.rec?.failingSince) - Number(!!y.rec?.failingSince));
    const ready = pusher ? await pusher.ready() : false;
    const evicted: string[] = [];
    let budget = MAX_PUSHES_PER_TICK;
    for (const { id, rec } of order) {
      // One device's error (a corrupt record, an unexpected throw) never stops the others or the tick record.
      try {
        if (!rec) continue;
        if (evictable(rec, nowMs)) {
          await kv.delete(deviceKey(id));
          evicted.push(id);
          continue;
        }
        if (!rec.alerts) continue;
        counts.devices++;
        const state: NightState = rec.night?.key === night.key ? rec.night : { key: night.key, highest: null, sent: 0, open: false };
        const d = decide(rec.alerts, state, act, prevValue, inQuietHours(rec.alerts.quietHours, nowMs));
        if (!d || !ready || !backoffAllows(rec, nowMs)) continue;
        if (budget === 0) {
          counts.spilled++;
          continue;
        }
        budget--; // failed attempts count too
        const text = alertText(d);
        const outcome = await pusher!.send({
          endpoint: rec.alerts.subscription.endpoint, keys: rec.alerts.subscription.keys,
          payload: notificationPayload({ ...text, navigate: `${appUrl}/`, tag: `aurora-${night.key}`, kind: d.kind, night: night.key }),
          ttlSeconds: Math.max(60, (night.end - nowMs) / 1000), topic: `night-${night.key}`, urgency: 'high',
        });
        let next: DeviceRecord | null = null;
        if (outcome === 'sent') {
          next = { ...rec, night: afterSend(state, d), lastSentAt: isoNoMs(at), lastOkAt: isoNoMs(at), failingSince: null };
          counts[d.kind === 'eased' ? 'eased' : 'sent']++;
        } else if (outcome === 'gone') {
          next = { ...rec, alerts: null, failingSince: null };
          counts.gone++;
        } else {
          counts.failed++;
          next = afterFailure(rec, isoNoMs(at));
        }
        if (next) await writeDevice(kv, id, next);
      } catch (err) {
        counts.errors++;
        deps.log(JSON.stringify({ run: 'alerts', error: 'device failed', name: (err as Error).name }));
      }
    }
    if (evicted.length) {
      const idx = await readIndex(kv);
      await writeIndex(kv, { v: 1, devices: idx.devices.filter((d) => !evicted.includes(d.id)) });
      counts.evicted = evicted.length;
    }
    if (!ready && counts.devices) deps.log(JSON.stringify({ run: 'alerts', warning: 'push not configured' }));
  }

  const tick: TickRecord = { v: 1, at: isoNoMs(at), night: night?.key ?? null, kp: act.value, src: act.source };
  const changed = !prev || prev.night !== tick.night || prev.kp !== tick.kp || prev.src !== tick.src;
  if (changed || nowMs - Date.parse(prev.at) >= TICK_HEARTBEAT_MS) await kv.put(TICK_KEY, JSON.stringify(tick));
  deps.log(JSON.stringify({ run: 'alerts', night: tick.night, kp: act.value, src: act.source, ...counts }));
}
