// Generates a VAPID (RFC 8292) P-256 key pair for Web Push.
//   node apps/worker/scripts/gen-vapid.mjs <private-key-file>
// Writes the private key as a JWK to <private-key-file> (created new, owner-only; refuses to overwrite) and prints only
// the public key (base64url, uncompressed point). The private key is never printed. Then:
//   npx wrangler secret put VAPID_PRIVATE_KEY < <private-key-file>   (and delete the file)
//   put the printed key in wrangler.jsonc "vars" as VAPID_PUBLIC_KEY
import { writeFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

const out = process.argv[2];
if (!out) {
  console.error('usage: node apps/worker/scripts/gen-vapid.mjs <private-key-file>');
  process.exit(2);
}
const { subtle } = webcrypto;
const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await subtle.exportKey('jwk', pair.privateKey);
const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
try {
  writeFileSync(out, JSON.stringify({ kty: jwk.kty, crv: jwk.crv, d: jwk.d, x: jwk.x, y: jwk.y }), { flag: 'wx', mode: 0o600 });
} catch (err) {
  console.error(`could not create ${out}: ${err.code ?? err.message} (it must not exist yet)`);
  process.exit(1);
}
console.log(Buffer.from(raw).toString('base64url'));
