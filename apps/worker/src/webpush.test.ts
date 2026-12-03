import { describe, expect, it } from 'vitest';
import { b64urlDecode, b64urlEncode, createPusher, decodeKeys, encryptPayload, importVapidKey, isPushServiceHost, vapidJwt } from './webpush.ts';

const d = (s: string) => b64urlDecode(s.replace(/\s+/g, ''))!;

// RFC 8291 §5 and Appendix A, copied from the RFC text (rfc-editor.org/rfc/rfc8291.txt).
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  message: `DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
            mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
            pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`,
};

const xy = (pub: Uint8Array) => ({ x: b64urlEncode(pub.subarray(1, 33)), y: b64urlEncode(pub.subarray(33, 65)) });

async function keyPairFrom(dB64: string, pubB64: string, alg: 'ECDH' | 'ECDSA'): Promise<CryptoKeyPair> {
  const pub = d(pubB64);
  const usages = alg === 'ECDH' ? ['deriveBits'] : ['sign'];
  const privateKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: dB64, ...xy(pub) }, { name: alg, namedCurve: 'P-256' }, false, usages);
  const publicKey = await crypto.subtle.importKey('raw', pub, { name: alg, namedCurve: 'P-256' }, true, alg === 'ECDH' ? [] : ['verify']);
  return { privateKey, publicKey };
}

/** RFC 8291 decryption as a user agent does it, to check messages this module encrypts with random keys. */
async function decrypt(message: Uint8Array, uaPrivateB64: string, uaPublicB64: string, authB64: string): Promise<string> {
  const salt = message.subarray(0, 16);
  const idlen = message[20]!;
  const asPublic = message.subarray(21, 21 + idlen);
  const ua = await keyPairFrom(uaPrivateB64, uaPublicB64, 'ECDH');
  const as = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as } as unknown as SubtleCryptoDeriveKeyAlgorithm, ua.privateKey, 256));
  const hk = async (s: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const te = new TextEncoder();
  const ikm = await hk(d(authB64), secret, new Uint8Array([...te.encode('WebPush: info\0'), ...d(uaPublicB64), ...asPublic]), 32);
  const cek = await hk(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hk(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), message.subarray(21 + idlen)));
  expect(plain.at(-1)).toBe(2); // last-record delimiter
  return new TextDecoder().decode(plain.subarray(0, -1));
}

describe('RFC 8291 message encryption', () => {
  it('reproduces the RFC 8291 §5 worked example byte for byte', async () => {
    const keys = decodeKeys({ p256dh: RFC.uaPublic, auth: RFC.auth })!;
    const sender = await keyPairFrom(RFC.asPrivate, RFC.asPublic, 'ECDH');
    const out = await encryptPayload(new TextEncoder().encode(RFC.plaintext), keys, { sender, salt: d(RFC.salt) });
    // 86-byte header + 41-byte plaintext + 0x02 + 16-byte tag. (The RFC's request says "Content-Length: 145", but its
    // own message decodes to 144 bytes.)
    expect(out.byteLength).toBe(86 + 41 + 1 + 16);
    expect(b64urlEncode(out)).toBe(RFC.message.replace(/\s+/g, ''));
  });

  it('round-trips a random-key message through user-agent decryption', async () => {
    const out = await encryptPayload(new TextEncoder().encode('{"web_push":8030}'), decodeKeys({ p256dh: RFC.uaPublic, auth: RFC.auth })!);
    expect(await decrypt(out, RFC.uaPrivate, RFC.uaPublic, RFC.auth)).toBe('{"web_push":8030}');
    expect(new DataView(out.buffer, out.byteOffset).getUint32(16)).toBe(4096);
  });

  it('rejects malformed subscription keys and points not on the curve', async () => {
    expect(decodeKeys({ p256dh: RFC.uaPublic.slice(0, -4), auth: RFC.auth })).toBeNull();
    expect(decodeKeys({ p256dh: RFC.uaPublic, auth: 'AAAA' })).toBeNull();
    expect(decodeKeys({ p256dh: 'not base64!', auth: RFC.auth })).toBeNull();
    const offCurve = d(RFC.uaPublic);
    offCurve[64] = offCurve[64]! ^ 1;
    await expect(encryptPayload(new Uint8Array(1), { uaPublic: offCurve, authSecret: d(RFC.auth) })).rejects.toThrow();
  });
});

async function vapidPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const pub = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer));
  return { pair, jwk, pub };
}

describe('RFC 8292 VAPID', () => {
  it('signs an ES256 JWT that verifies with the public key and carries aud, exp and sub', async () => {
    const { pair, jwk, pub } = await vapidPair();
    for (const privateKey of [JSON.stringify(jwk), jwk.d!]) {
      const key = await importVapidKey({ publicKey: pub, privateKey, subject: 'https://aurora.example' });
      expect(key).not.toBeNull();
      const jwt = await vapidJwt(key!, 'https://web.push.apple.com', 'https://aurora.example', 1_800_000_000);
      const [h, c, s] = jwt.split('.') as [string, string, string];
      expect(JSON.parse(new TextDecoder().decode(d(h)))).toEqual({ typ: 'JWT', alg: 'ES256' });
      expect(JSON.parse(new TextDecoder().decode(d(c)))).toEqual({ aud: 'https://web.push.apple.com', exp: 1_800_000_000, sub: 'https://aurora.example' });
      expect(d(s).byteLength).toBe(64);
      const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, d(s), new TextEncoder().encode(`${h}.${c}`));
      expect(ok).toBe(true);
      const tampered = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, d(s), new TextEncoder().encode(`${h}.${c}x`));
      expect(tampered).toBe(false);
    }
  });

  it('refuses a private key that does not belong to the advertised public key, or garbage', async () => {
    const a = await vapidPair();
    const b = await vapidPair();
    expect(await importVapidKey({ publicKey: b.pub, privateKey: JSON.stringify(a.jwk), subject: 'x' })).toBeNull();
    expect(await importVapidKey({ publicKey: a.pub, privateKey: '{not json', subject: 'x' })).toBeNull();
    expect(await importVapidKey({ publicKey: 'short', privateKey: a.jwk.d!, subject: 'x' })).toBeNull();
  });
});

describe('createPusher', () => {
  it('posts an encrypted aes128gcm body with VAPID, TTL, Topic and Urgency, reusing one JWT per origin', async () => {
    const { jwk, pub } = await vapidPair();
    const seen: { url: string; init: RequestInit }[] = [];
    const statuses = [201, 201, 410, 404, 500, 429];
    const pusher = createPusher({ publicKey: pub, privateKey: JSON.stringify(jwk), subject: 'https://aurora.example' }, async (url, init) => {
      seen.push({ url, init });
      return new Response(null, { status: statuses[seen.length - 1]! });
    }, () => 1_800_000_000);
    const msg = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: RFC.uaPublic, auth: RFC.auth }, payload: '{"x":1}', ttlSeconds: 600.4, topic: 'night-2026-12-03', urgency: 'high' as const };
    const outcomes = [];
    for (let i = 0; i < statuses.length; i++) outcomes.push(await pusher.send(msg));
    expect(outcomes).toEqual(['sent', 'sent', 'gone', 'gone', 'failed', 'failed']);
    const h = seen[0]!.init.headers as Record<string, string>;
    expect(h['Content-Encoding']).toBe('aes128gcm');
    expect(h.TTL).toBe('600');
    expect(h.Topic).toBe('night-2026-12-03');
    expect(h.Urgency).toBe('high');
    expect(h.Authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${pub}$`));
    expect((seen[1]!.init.headers as Record<string, string>).Authorization).toBe(h.Authorization); // same JWT reused
    expect(await decrypt(seen[0]!.init.body as Uint8Array, RFC.uaPrivate, RFC.uaPublic, RFC.auth)).toBe('{"x":1}');
  });

  it('fails without a usable VAPID key, never calling the push service', async () => {
    let calls = 0;
    const pusher = createPusher({ publicKey: 'bad', privateKey: 'bad', subject: 'x' }, async () => (calls++, new Response(null, { status: 201 })), () => 0);
    expect(await pusher.ready()).toBe(false);
    expect(await pusher.send({ endpoint: 'https://web.push.apple.com/a', keys: { p256dh: RFC.uaPublic, auth: RFC.auth }, payload: '{}', ttlSeconds: 60, topic: 't', urgency: 'normal' })).toBe('failed');
    expect(calls).toBe(0);
  });

  it('allows only known push service hosts', () => {
    for (const h of ['web.push.apple.com', 'api.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'wns2-by3p.notify.windows.com']) expect(isPushServiceHost(h)).toBe(true);
    for (const h of ['evil.example', 'push.apple.com.evil.example', 'googleapis.com', 'localhost', '127.0.0.1']) expect(isPushServiceHost(h)).toBe(false);
  });
});
