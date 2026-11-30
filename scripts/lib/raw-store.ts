import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

const KEPT_HEADERS = ['last-modified', 'x-ratelimit-cost', 'x-ratelimit-remaining', 'content-type'];

/** A capture folder: verbatim responses plus manifest.json (url, retrievedAt, status, sha256, bytes). */
export class RawStore {
  readonly entries: ManifestEntry[] = [];
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    const m = join(dir, 'manifest.json');
    if (existsSync(m)) this.entries.push(...(JSON.parse(readFileSync(m, 'utf8')) as { entries: ManifestEntry[] }).entries);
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
      sha256: createHash('sha256').update(raw.body).digest('hex'),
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

  /** The saved response as a RawResponse, or null if it was never captured. */
  load(key: string): RawResponse | null {
    const e = this.entries.find((x) => x.key === key);
    if (!e) return null;
    return { url: e.url, requestBody: e.requestBody, status: e.status, retrievedAt: e.retrievedAt, headers: e.headers, body: readFileSync(join(this.dir, e.file), 'utf8') };
  }
}
