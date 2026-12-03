// Alert devices in KV: one key per device plus one index key the alert tick reads (no list(): KV Free allows 1,000 a
// day). A device holds a SHA-256 of its secret, never the secret, and no location: alerts carry a Kp threshold only.
import { b64urlDecode, b64urlEncode, type PushKeys } from './webpush.ts';
import type { Kv } from './types.ts';

export const deviceKey = (id: string) => `device:${id}`;
export const INDEX_KEY = 'devices:index';
/** 16 random bytes, base64url. */
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** 32 random bytes, base64url. */
export const DEVICE_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export interface AlertPrefs {
  subscription: { endpoint: string; keys: PushKeys };
  /** Kp the phone computed for this user (lowest kpReq among sites in range); the server never sees a location. */
  kpThreshold: number;
  quietHours: { start: string; end: string; timeZone: string } | null;
  nightlyCap: number;
}

/** Per (device, night) alert state: methodology §10.3 as adapted for activity-only alerts (policy alerts-a1). */
export interface NightState {
  /** Toronto evening date, YYYY-MM-DD. */
  key: string;
  /** Highest Kp already alerted tonight (null before the first alert). */
  highest: number | null;
  /** Notifications sent tonight, eased-off notices included (capped by nightlyCap). */
  sent: number;
  /** An alert is outstanding: one eased-off notice may follow it. */
  open: boolean;
}

export interface DeviceRecord {
  v: 1;
  secretHash: string;
  createdAt: string;
  alerts: AlertPrefs | null;
  night: NightState | null;
  lastSentAt: string | null;
  /** First failed push (not 404/410) since the last success; drives backoff and eviction. Cleared by a success. */
  failingSince: string | null;
  /** Last push the push service accepted (alert or test). */
  lastOkAt?: string;
  /** Failure records written per UTC day (≤ FAIL_WRITES_PER_DAY), so a flapping push service cannot spend KV writes. */
  failWrites?: { day: string; n: number };
  /** Test pushes and preference changes per UTC day (abuse limits that cost no extra KV write). */
  tests: { day: string; n: number } | null;
  changes: { day: string; n: number } | null;
  /** Last re-sync or test; drives the weekly TTL refresh. */
  lastSeenAt?: string;
}

export interface DeviceIndex {
  v: 1;
  /** Registered devices with their UTC registration day (counts the daily cap with no extra key). */
  devices: { id: string; day: string }[];
}

export async function readDevice(kv: Kv, id: string): Promise<DeviceRecord | null> {
  const raw = await kv.get(deviceKey(id));
  if (raw === null) return null;
  try {
    const r = JSON.parse(raw) as DeviceRecord;
    return r?.v === 1 && typeof r.secretHash === 'string' ? r : null;
  } catch {
    return null;
  }
}

/** A device is evicted once its pushes have failed for this long, or if it never had a push accepted this long after registering. */
/** Outcome reports: one key per device and night (`outcome:<night>:<deviceId>`), at most this many writes each. */
export const OUTCOME_WRITES_PER_NIGHT = 3;
/** Nights accepted: the UTC day and the 2 before (a report is asked at the site and again on the next open). */
export const OUTCOME_NIGHTS_BACK = 2;

export const EVICT_AFTER_MS = 48 * 3600 * 1000;
export const FAIL_WRITES_PER_DAY = 2;
const TICK_MS = 600_000;

export function evictable(r: DeviceRecord, nowMs: number): boolean {
  // A reports-only device (no alert subscription) can never have a push accepted: it lives on its KV TTL instead,
  // so it is not evicted and re-registered every 48 h (each re-registration would spend the daily new-device cap).
  if (!r.alerts) return false;
  if (r.failingSince && nowMs - Date.parse(r.failingSince) > EVICT_AFTER_MS) return true;
  return !r.lastOkAt && nowMs - Date.parse(r.createdAt) > EVICT_AFTER_MS;
}

/**
 * Exponential backoff for a failing device, from the time of its first failure (no write per failure): it is tried
 * again 2, 4, 8, 16 … ticks later, skipping 1, 1, 3, 7 … ticks in between.
 */
export function backoffAllows(r: DeviceRecord, nowMs: number): boolean {
  if (!r.failingSince) return true;
  const n = Math.round((nowMs - Date.parse(r.failingSince)) / TICK_MS);
  return n >= 2 && (n & (n - 1)) === 0;
}

/** The record after a failed push: starts a failure episode if none is open and today's failure writes allow; else null (no write). */
export function afterFailure(r: DeviceRecord, at: string): DeviceRecord | null {
  const day = at.slice(0, 10);
  const n = r.failWrites?.day === day ? r.failWrites.n : 0;
  if (r.failingSince || n >= FAIL_WRITES_PER_DAY) return null;
  return { ...r, failingSince: at, failWrites: { day, n: n + 1 } };
}

/** Device keys expire unless the device is used (re-sync, test, push) within this; every write renews it. */
export const DEVICE_TTL_S = 45 * 24 * 3600;

export const writeDevice = (kv: Kv, id: string, r: DeviceRecord) => kv.put(deviceKey(id), JSON.stringify(r), { expirationTtl: DEVICE_TTL_S });

export async function readIndex(kv: Kv): Promise<DeviceIndex> {
  const raw = await kv.get(INDEX_KEY);
  try {
    const idx = raw === null ? null : (JSON.parse(raw) as DeviceIndex);
    if (idx?.v === 1 && Array.isArray(idx.devices)) return { v: 1, devices: idx.devices.filter((d) => DEVICE_ID_RE.test(d?.id ?? '')) };
  } catch {
    // an unreadable index is rebuilt by registrations and alert re-syncs (PUT adds a missing id)
  }
  return { v: 1, devices: [] };
}

export const writeIndex = (kv: Kv, idx: DeviceIndex) => kv.put(INDEX_KEY, JSON.stringify(idx));

export const randomB64url = (bytes: number) => b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** Equal-length byte comparison whose time does not depend on where the inputs differ. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** The bearer token of an Authorization header, or null. */
export function bearer(header: string | undefined): string | null {
  const m = /^Bearer ([^\s]+)$/.exec(header ?? '');
  return m ? m[1]! : null;
}

/** True when `secret` hashes to the stored hash. Both sides are 32-byte digests, compared in constant time. */
export async function secretMatches(secret: string, storedHash: string): Promise<boolean> {
  const stored = b64urlDecode(storedHash);
  return stored !== null && constantTimeEqual(await sha256(secret), stored);
}

/** Same comparison for the admin token: both sides hashed first, so lengths never leak. Unset token → false. */
export async function tokenMatches(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!given || !expected) return false;
  return constantTimeEqual(await sha256(given), await sha256(expected));
}
