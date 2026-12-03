// apps/worker/scripts/gen-vapid.mjs: the private key goes only to the file, stdout is only the public key, and the two
// belong together (the same checks apps/worker/src/webpush.ts importVapidKey makes before signing).
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../apps/worker/scripts/gen-vapid.mjs', import.meta.url));

describe('gen-vapid.mjs', () => {
  it('writes the private JWK to the file, prints only the matching public key, and refuses to overwrite', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aurora-vapid-'));
    try {
      const file = join(dir, 'vapid.jwk');
      const stdout = execFileSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
      const jwk = JSON.parse(readFileSync(file, 'utf8')) as { kty: string; crv: string; d: string; x: string; y: string };
      expect(Object.keys(jwk).sort()).toEqual(['crv', 'd', 'kty', 'x', 'y']);
      expect(stdout).toMatch(/^[A-Za-z0-9_-]{87}\n$/);
      expect(stdout).not.toContain(jwk.d);
      const pub = Buffer.from(stdout.trim(), 'base64url');
      expect(pub[0]).toBe(4);
      expect([pub.subarray(1, 33).toString('base64url'), pub.subarray(33).toString('base64url')]).toEqual([jwk.x, jwk.y]);
      const { subtle } = webcrypto;
      const alg = { name: 'ECDSA', namedCurve: 'P-256' } as const;
      const priv = await subtle.importKey('jwk', jwk, alg, false, ['sign']);
      const verify = await subtle.importKey('raw', pub, alg, false, ['verify']);
      const data = new TextEncoder().encode('header.claims');
      const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, data);
      expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verify, sig, data)).toBe(true);
      expect(() => execFileSync(process.execPath, [SCRIPT, file], { stdio: 'pipe' })).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
