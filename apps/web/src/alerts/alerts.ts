// Activity-only alerts (owner decision 2026-12-02): the phone computes a Kp threshold, the Worker watches the SWPC
// forecast and pushes when activity reaches it. The server gets the threshold, quiet hours and nightly cap; never a
// location. The device id and secret live on this device only.
import { readJson, writeJson, type KeyValueStore } from '../lib/storage.ts';
import { loadOutcomes, markRejected, markUploaded, toUpload } from '../expedition/outcomes.ts';
import { isIos } from '../lib/maps.ts';

export interface Device { id: string; secret: string }
export interface AlertSettings {
  /** This phone's server credentials: made for alerts, or for sharing reports alone (no push subscription). */
  device: Device | null;
  /** Alerts are on (a push subscription is registered for `device`). */
  alertsOn: boolean;
  quietHours: { start: string; end: string } | null;
  nightlyCap: 1 | 2 | 3;
  /** Upload "Did you see it?" reports from live expeditions. Off by default. */
  shareReports: boolean;
  /** The registration code this server accepted (kept on the device only), to register again after an eviction. */
  registrationCode: string | null;
  /** The threshold and zone last sent, so the settings can be re-sent after a transparent re-registration. */
  lastSync: { kp: number; timeZone: string } | null;
}
export const DEFAULT_ALERTS: AlertSettings = { device: null, alertsOn: false, quietHours: null, nightlyCap: 2, shareReports: false, registrationCode: null, lastSync: null };

const KEY = 'aurora.alerts.v1';
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^[\w-]{8,128}$/;
const okDevice = (d: unknown): d is Device => typeof d === 'object' && d !== null && ID.test(String((d as Device).id)) && typeof (d as Device).secret === 'string' && (d as Device).secret.length >= 16 && (d as Device).secret.length <= 256;

export function parseAlerts(raw: unknown): AlertSettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const q = r.quietHours as Record<string, unknown> | null | undefined;
  const ls = r.lastSync as Record<string, unknown> | null | undefined;
  const device = okDevice(r.device) ? { id: r.device.id, secret: r.device.secret } : null;
  return {
    device,
    // Settings saved before sharing could create a device had one only when alerts were on.
    alertsOn: device !== null && (r.alertsOn === true || r.alertsOn === undefined),
    quietHours: q && HHMM.test(String(q.start)) && HHMM.test(String(q.end)) ? { start: String(q.start), end: String(q.end) } : null,
    nightlyCap: r.nightlyCap === 1 || r.nightlyCap === 3 ? r.nightlyCap : 2,
    shareReports: r.shareReports === true,
    registrationCode: typeof r.registrationCode === 'string' && r.registrationCode.length > 0 && r.registrationCode.length <= 200 ? r.registrationCode : null,
    lastSync: typeof ls?.kp === 'number' && ls.kp >= 0 && ls.kp <= 9 && typeof ls.timeZone === 'string' ? { kp: ls.kp, timeZone: ls.timeZone } : null,
  };
}
export const loadAlerts = (store?: KeyValueStore | null) => readJson(KEY, parseAlerts, DEFAULT_ALERTS, store);
export const saveAlerts = (a: AlertSettings, store?: KeyValueStore | null) => writeJson(KEY, a, store);

/** "Kp 4.7: active, below storm level". Kp is an activity index, never a chance (PRODUCT_SPEC section 8). */
export function kpWords(kp: number): string {
  const k = Math.round(kp * 10) / 10;
  const word = kp < 4 ? 'unsettled' : kp < 5 ? 'active, below storm level' : kp < 6 ? 'minor storm (G1)' : kp < 7 ? 'moderate storm (G2)' : kp < 8 ? 'strong storm (G3)' : kp < 9 ? 'severe storm (G4)' : 'extreme storm (G5)';
  return `Kp ${k.toFixed(1)}: ${word}`;
}

// ─── The Worker API (TECHNICAL_ARCHITECTURE section 8, the Phase 5 contract). Responses are checked here. ───
export class ApiError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`); }
}
const auth = (d: Device) => ({ Authorization: `Bearer ${d.secret}` });
async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`/v1${path}`, { cache: 'no-store', ...init, headers: { Accept: 'application/json', ...init.headers } });
  if (!res.ok) throw new ApiError(res.status);
  return res;
}
const jsonBody = (body: unknown): RequestInit => ({ body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

/** The VAPID public key, and whether registering a device needs a registration code. */
export async function serverInfo(): Promise<{ key: string; codeRequired: boolean }> {
  const j = (await (await call('/push/public-key')).json()) as { key?: unknown; registrationCode?: unknown };
  if (typeof j.key !== 'string' || !/^[\w-]{40,200}$/.test(j.key)) throw new Error('bad key');
  return { key: j.key, codeRequired: j.registrationCode === true };
}
/** The server has no room for another device (HTTP 503 on registration). */
export class ServerFullError extends Error {}
/** POST /v1/devices, the code (when the server needs one) as a Bearer token; a 403 (ApiError) means it was refused. */
export async function registerDevice(code?: string | null): Promise<Device> {
  let res: Response;
  try {
    res = await call('/devices', { method: 'POST', ...(code ? { headers: { Authorization: `Bearer ${code}` } } : {}) });
  } catch (e) {
    throw e instanceof ApiError && e.status === 503 ? new ServerFullError('full') : e;
  }
  const j = (await res.json()) as { deviceId?: unknown; deviceSecret?: unknown };
  const d = { id: j.deviceId, secret: j.deviceSecret };
  if (!okDevice(d)) throw new Error('bad device');
  return d;
}
export interface AlertBody { subscription: PushSubscriptionJSON; kpThreshold: number; quietHours: { start: string; end: string; timeZone: string } | null; nightlyCap: 1 | 2 | 3 }
export async function putAlerts(d: Device, body: AlertBody): Promise<void> {
  const init = jsonBody(body);
  await call(`/devices/${d.id}/alerts`, { ...init, method: 'PUT', headers: { ...(init.headers as Record<string, string>), ...auth(d) } });
}
export interface DeviceStatus { lastCheckedAt: string | null; lastSentAt: string | null; healthy: boolean }
export async function deviceStatus(d: Device): Promise<DeviceStatus> {
  const j = (await (await call(`/devices/${d.id}`, { headers: auth(d) })).json()) as Record<string, unknown>;
  const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
  return { lastCheckedAt: time(j.lastCheckedAt), lastSentAt: time(j.lastSentAt), healthy: j.healthy === true };
}
export const sendTest = async (d: Device) => void (await call(`/devices/${d.id}/test`, { method: 'POST', headers: auth(d) }));
export async function deleteDevice(d: Device): Promise<void> {
  try {
    await call(`/devices/${d.id}`, { method: 'DELETE', headers: auth(d) });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e; // already gone is gone
  }
}

/**
 * Uploads pending live reports when sharing is on, with this phone's device credentials (the Worker takes `eye` as a
 * boolean). A 400 marks that report rejected (kept here, never retried) and moves on; a 429 or a network or server
 * error stops, and the rest are tried on the next save or open.
 */
export async function uploadReports(settings: AlertSettings, save: Save, store?: KeyValueStore | null): Promise<number> {
  if (!settings.shareReports || !settings.device) return 0;
  let cur = settings;
  const keep: Save = (n) => { cur = n; save(n); };
  const sent: string[] = [];
  const rejected: string[] = [];
  for (const r of toUpload(loadOutcomes(store))) {
    const init = jsonBody({ siteId: r.siteId, night: r.night, eye: r.eye === 'yes', camera: r.camera, sky: r.sky, methodVersion: r.methodVersion, stateShown: r.stateShown, pShown: r.pShown, expedition: true });
    try {
      await withDevice(cur, keep, (d) => call(`/devices/${d.id}/outcomes`, { ...init, method: 'POST', headers: { ...(init.headers as Record<string, string>), ...auth(d) } }));
      sent.push(r.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) rejected.push(r.id);
      else break;
    }
  }
  if (sent.length) markUploaded(sent, store);
  if (rejected.length) markRejected(rejected, store);
  return sent.length;
}

// ─── Push on this device ───
type IosNavigator = Navigator & { standalone?: boolean };
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as IosNavigator).standalone === true;
export type PushSupport = 'ok' | 'install-first' | 'unsupported';
export function pushSupport(): PushSupport {
  const has = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (isIos() && !isStandalone()) return 'install-first'; // iOS: Home Screen web apps only (16.4+)
  return has ? 'ok' : 'unsupported';
}

export function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64url.length / 4) * 4, '='));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function registration(timeoutMs = 10_000): Promise<ServiceWorkerRegistration> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('service worker not ready')), timeoutMs)),
  ]);
}

export function alertBody(sub: PushSubscription, kp: number, s: AlertSettings, timeZone: string): AlertBody {
  return { subscription: sub.toJSON(), kpThreshold: kp, quietHours: s.quietHours && { ...s.quietHours, timeZone }, nightlyCap: s.nightlyCap };
}

export type Save = (s: AlertSettings) => void;
const evicted = (e: unknown) => e instanceof ApiError && (e.status === 401 || e.status === 404);

/** Re-sends the alert settings last synced, after a re-registration. Nothing when alerts are off. */
async function resendAlerts(d: Device, s: AlertSettings): Promise<void> {
  if (!s.alertsOn || !s.lastSync || pushSupport() !== 'ok') return;
  const sub = await (await registration()).pushManager.getSubscription();
  if (sub) await putAlerts(d, alertBody(sub, s.lastSync.kp, s, s.lastSync.timeZone));
}

/**
 * Runs `fn` with this phone's device. The server evicts devices (no accepted push within 48 h of registering, so a
 * sharing-only device always goes): on a 401 or 404 it registers again with the saved code, saves the new
 * credentials, re-sends the alert settings when alerts are on, and retries once.
 */
export async function withDevice<T>(s: AlertSettings, save: Save, fn: (d: Device, s: AlertSettings) => Promise<T>): Promise<T> {
  if (!s.device) throw new Error('no device');
  try {
    return await fn(s.device, s);
  } catch (e) {
    if (!evicted(e)) throw e;
    const next = { ...s, device: await registerDevice(s.registrationCode) };
    save(next);
    await resendAlerts(next.device, next);
    return fn(next.device, next);
  }
}

/** PUTs the alert settings and remembers the threshold sent. Returns the settings as saved. */
export async function syncAlerts(s: AlertSettings, save: Save, sub: PushSubscription, kp: number, timeZone: string): Promise<AlertSettings> {
  return withDevice(s, save, async (d, cur) => {
    const next = { ...cur, alertsOn: true, lastSync: { kp, timeZone } };
    await putAlerts(d, alertBody(sub, kp, next, timeZone));
    save(next);
    return next;
  });
}

/** Re-sync on app open: the current subscription and a freshly computed threshold. Quietly does nothing when off. */
export async function resync(s: AlertSettings, save: Save, kp: number, timeZone: string): Promise<'synced' | 'off' | 'lost'> {
  if (!s.alertsOn || !s.device || pushSupport() !== 'ok' || Notification.permission !== 'granted') return 'off';
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return 'lost';
  await syncAlerts(s, save, sub, kp, timeZone);
  return 'synced';
}
