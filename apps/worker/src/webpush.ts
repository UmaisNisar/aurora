// Web Push with WebCrypto only: RFC 8291 message encryption (aes128gcm, ECDH P-256, HKDF-SHA-256) and RFC 8292
// VAPID (ES256 JWT). The `web-push` package relies on Node's createECDH, which Workers do not have.

const enc = new TextEncoder();

// Key types taken from crypto.subtle itself, so this file compiles under Workers, DOM and Node typings alike (the
// scripts' typecheck reaches it through app.ts).
type Key = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
export interface KeyPair {
  publicKey: Key;
  privateKey: Key;
}
interface EcJwk {
  kty?: string;
  crv?: string;
  d?: string;
  x?: string;
  y?: string;
}

export function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url (padding optional) → bytes, or null when it is not base64url. */
export function b64urlDecode(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
};

/** HKDF-SHA-256 (RFC 5869) with WebCrypto, `length` bytes. */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** The subscription's keys as the browser gives them (PushSubscription.toJSON().keys), base64url. */
export interface PushKeys {
  p256dh: string;
  auth: string;
}

/** Uncompressed P-256 point (65 bytes, 0x04 prefix) and 16-byte auth secret, or null when either is malformed. */
export function decodeKeys(keys: PushKeys): { uaPublic: Uint8Array; authSecret: Uint8Array } | null {
  const uaPublic = b64urlDecode(keys.p256dh);
  const authSecret = b64urlDecode(keys.auth);
  if (!uaPublic || uaPublic.byteLength !== 65 || uaPublic[0] !== 0x04 || !authSecret || authSecret.byteLength !== 16) return null;
  return { uaPublic, authSecret };
}

/** True when p256dh is a point on P-256 (65 bytes starting 0x04 is not enough): WebCrypto validates it on import. */
export async function isValidP256(p256dh: string): Promise<boolean> {
  const bytes = decodeKeys({ p256dh, auth: 'AAAAAAAAAAAAAAAAAAAAAA' })?.uaPublic;
  if (!bytes) return false;
  try {
    await crypto.subtle.importKey('raw', bytes, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    return true;
  } catch {
    return false;
  }
}

/** Record size written in the header. One record holds the whole message (push services accept ≤ 4096 bytes). */
const RECORD_SIZE = 4096;

/**
 * RFC 8291 §3–4: one aes128gcm record. `sender` and `salt` are random per message; tests pass the RFC §5 values to
 * check the exact bytes. Throws if the receiver key is not a valid P-256 point (WebCrypto validates it on import).
 */
export async function encryptPayload(
  plaintext: Uint8Array,
  keys: { uaPublic: Uint8Array; authSecret: Uint8Array },
  fixed: { sender?: KeyPair; salt?: Uint8Array } = {},
): Promise<Uint8Array> {
  const sender = fixed.sender ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as unknown as KeyPair);
  const salt = fixed.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', sender.publicKey)) as ArrayBuffer);
  const ua = await crypto.subtle.importKey('raw', keys.uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  // The WebCrypto (and workerd) property is `public`; @cloudflare/workers-types spells it `$public`, hence the cast.
  const ecdh = { name: 'ECDH', public: ua } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0];
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdh, sender.privateKey, 256));
  const keyInfo = concat(enc.encode('WebPush: info\0'), keys.uaPublic, asPublic);
  const ikm = await hkdf(keys.authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // Last (only) record: the payload, then the 0x02 delimiter, no padding.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plaintext, Uint8Array.of(2))));
  const header = new Uint8Array(16 + 4 + 1);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.byteLength;
  return concat(header, asPublic, ciphertext);
}

// ─── VAPID (RFC 8292) ───────────────────────────────────────────────────────────────────────

export interface VapidConfig {
  /** Uncompressed public key, base64url (Worker var VAPID_PUBLIC_KEY). */
  publicKey: string;
  /** Worker secret VAPID_PRIVATE_KEY: a P-256 private JWK (JSON) or its base64url `d`. */
  privateKey: string;
  /** `mailto:` or `https:` contact (Worker var VAPID_SUBJECT). */
  subject: string;
}

/** The signing key from the secret: a JWK as-is, or a bare `d` completed with x/y from the public key. Null when unusable. */
export async function importVapidKey(cfg: VapidConfig): Promise<Key | null> {
  const pub = b64urlDecode(cfg.publicKey);
  if (!pub || pub.byteLength !== 65 || pub[0] !== 0x04) return null;
  let jwk: EcJwk;
  const raw = cfg.privateKey.trim();
  if (raw.startsWith('{')) {
    try {
      jwk = JSON.parse(raw) as EcJwk;
    } catch {
      return null;
    }
  } else {
    jwk = { kty: 'EC', crv: 'P-256', d: raw, x: b64urlEncode(pub.subarray(1, 33)), y: b64urlEncode(pub.subarray(33, 65)) };
  }
  // The private key must belong to the advertised public key, or every push is rejected by the push service.
  if (jwk.x !== b64urlEncode(pub.subarray(1, 33)) || jwk.y !== b64urlEncode(pub.subarray(33, 65))) return null;
  try {
    return await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y, ext: false }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  } catch {
    return null;
  }
}

/** RFC 8292 §2: ES256 JWT for the push service's origin. WebCrypto's ECDSA output is already JWS's r‖s form. */
export async function vapidJwt(key: Key, audience: string, subject: string, expSeconds: number): Promise<string> {
  const part = (o: object) => b64urlEncode(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: expSeconds, sub: subject })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
  return `${unsigned}.${b64urlEncode(sig)}`;
}

/** JWTs live 12 h (RFC 8292 allows ≤ 24 h); one is reused per push-service origin until 1 h before it expires. */
const JWT_LIFETIME_S = 12 * 3600;
const JWT_REUSE_MARGIN_S = 3600;

/** Push service hosts this Worker will send to (Apple, Google/Chrome, Mozilla, Microsoft). Anything else is refused at registration. */
export function isPushServiceHost(host: string): boolean {
  return host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' || host === 'web.push.apple.com'
    || host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com');
}

export type PushOutcome = 'sent' | 'gone' | 'failed';

export interface PushMessage {
  endpoint: string;
  keys: PushKeys;
  payload: string;
  ttlSeconds: number;
  /** RFC 8030 Topic: a newer message with the same topic replaces an undelivered older one (≤ 32 base64url chars). */
  topic: string;
  urgency: 'normal' | 'high';
}

/**
 * Sends Web Push messages for one invocation or isolate: the VAPID key is imported once and a JWT is reused per
 * push-service origin. 404/410 mean the subscription is gone (the caller deletes it); anything else not 2xx failed.
 * Never logs the endpoint, keys or payload.
 */
export function createPusher(cfg: VapidConfig, fetchFn: (url: string, init: RequestInit) => Promise<Response>, nowS: () => number) {
  let key: Promise<Key | null> | null = null;
  const jwts = new Map<string, { jwt: string; exp: number }>();
  return {
    async ready(): Promise<boolean> {
      return (await (key ??= importVapidKey(cfg))) !== null;
    },
    /** Never throws: a bad key, an encryption error or a network error is 'failed'. */
    async send(m: PushMessage): Promise<PushOutcome> {
      try {
        return await sendOnce(m);
      } catch {
        return 'failed';
      }
    },
  };
  async function sendOnce(m: PushMessage): Promise<PushOutcome> {
    const k = await (key ??= importVapidKey(cfg));
    const ks = decodeKeys(m.keys);
    if (!k || !ks) return 'failed';
    const aud = new URL(m.endpoint).origin;
    let t = jwts.get(aud);
    if (!t || t.exp - nowS() < JWT_REUSE_MARGIN_S) {
      const exp = nowS() + JWT_LIFETIME_S;
      t = { jwt: await vapidJwt(k, aud, cfg.subject, exp), exp };
      jwts.set(aud, t);
    }
    const body = await encryptPayload(enc.encode(m.payload), ks);
    let res: Response;
    try {
      res = await fetchFn(m.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${t.jwt}, k=${cfg.publicKey}`,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(Math.max(0, Math.round(m.ttlSeconds))),
          Topic: m.topic,
          Urgency: m.urgency,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return 'failed';
    }
    await res.body?.cancel();
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.status >= 200 && res.status < 300 ? 'sent' : 'failed';
  }
}
export type Pusher = ReturnType<typeof createPusher>;
