import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RawStore } from './raw-store.ts';

const dirs: string[] = [];
const fresh = () => { const d = mkdtempSync(join(tmpdir(), 'aurora-raw-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const raw = (body: string) => ({ url: 'https://example.test/x', requestBody: null, status: 200, retrievedAt: '2026-11-30T03:00:00Z', headers: {}, body });

describe('RawStore.load verifies sha256 against the manifest', () => {
  it('returns the saved response unchanged', () => {
    const dir = fresh();
    new RawStore(dir).save('k', raw('line one\nline two\n'));
    expect(new RawStore(dir).load('k')?.body).toBe('line one\nline two\n');
  });

  it('throws a clear error when the file changed after capture (e.g. CRLF conversion)', () => {
    const dir = fresh();
    new RawStore(dir).save('k', raw('line one\nline two\n'));
    writeFileSync(join(dir, 'k.json'), 'line one\r\nline two\r\n');
    expect(() => new RawStore(dir).load('k')).toThrow(/k\.json: contents differ from the capture \(sha256 .*manifest says .*line endings/);
  });

  it('returns null for a key that was never captured', () => {
    expect(new RawStore(fresh()).load('absent')).toBeNull();
  });
});
