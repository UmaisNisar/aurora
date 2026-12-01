import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEPT_HEADERS, type RawSource } from '../../packages/bundle/src/index.ts';
import type { RawResponse } from '../../packages/providers/src/index.ts';

export interface ManifestEntry {
  key: string; // stable name the builder looks up, e.g. "om-forecast"
  file: string;
  url: string;
  requestBody: string | null;
  retrievedAt: string;
  status: number;
  sha256: string;
  bytes: number;
  /** Only headers we rely on: Last-Modified (issue time) and Open-Meteo's rate-limit bookkeeping. */
  headers: Record<string, string>;
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** A capture folder: verbatim responses plus manifest.json (url, retrievedAt, status, sha256, bytes). */
export class RawStore implements RawSource {
  readonly entries: ManifestEntry[] = [];
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    const m = join(dir, 'manifest.json');
    if (existsSync(m)) this.entries.push(...(JSON.parse(readFileSync(m, 'utf8')) as { entries: ManifestEntry[] }).entries);
  }

  get name(): string {
    return this.dir;
  }

  save(key: string, raw: RawResponse, ext = 'json'): ManifestEntry {
    const file = `${key}.${ext}`;
    writeFileSync(join(this.dir, file), raw.body);
    const headers = Object.fromEntries(KEPT_HEADERS.filter((h) => raw.headers[h] !== undefined).map((h) => [h, raw.headers[h]!]));
    const entry: ManifestEntry = {
      key,
      file,
      url: raw.url,
      requestBody: raw.requestBody,
      retrievedAt: raw.retrievedAt,
      status: raw.status,
      sha256: sha256(raw.body),
      bytes: Buffer.byteLength(raw.body),
      headers,
    };
    const i = this.entries.findIndex((e) => e.key === key);
    if (i >= 0) this.entries[i] = entry;
    else this.entries.push(entry);
    writeFileSync(join(this.dir, 'manifest.json'), `${JSON.stringify({ entries: this.entries }, null, 1)}\n`);
    return entry;
  }

  has(key: string): boolean {
    return this.entries.some((e) => e.key === key && e.status === 200);
  }

  /**
   * The saved response as a RawResponse, or null if it was never captured. Throws if the file's bytes no
   * longer match the manifest's sha256 (e.g. a checkout converted line endings): a changed response is
   * not the one that was captured, so nothing may be built from it.
   */
  load(key: string): RawResponse | null {
    const e = this.entries.find((x) => x.key === key);
    if (!e) return null;
    const path = join(this.dir, e.file);
    const bytes = readFileSync(path);
    const actual = sha256(bytes);
    if (actual !== e.sha256) {
      throw new Error(`${path}: contents differ from the capture (sha256 ${actual.slice(0, 12)}…, manifest says ${e.sha256.slice(0, 12)}…). `
        + 'A checkout that converts line endings does this (see .gitattributes); restore the file with `git checkout -- data/raw` or recapture.');
    }
    return { url: e.url, requestBody: e.requestBody, status: e.status, retrievedAt: e.retrievedAt, headers: e.headers, body: bytes.toString('utf8') };
  }
}
