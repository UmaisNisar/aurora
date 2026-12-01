// How a section snapshot is stored in KV and served by /v1/snapshot: a framed format, so the cron only copies
// provider bytes (no decoding, escaping or parsing of multi-MB bodies, which cost more CPU than Workers Free
// allows). The phone decodes it back into the in-memory `Snapshot`.
//
//   "AURORA-SNAPSHOT/2\n"  JSON header (one line) "\n"  body bytes, verbatim, in entry order
//
// The header names each body's exact byte length; the lengths must add up to exactly the bytes after the
// header line. Anything malformed rejects the whole section: framing that is wrong cannot be partly trusted.
// The format before this one (schema 1, the plain JSON of a `Snapshot`) is still read.

import type { FetchFailure, SectionId, Snapshot, SnapshotEntry } from './snapshot.ts';

export const SNAPSHOT_MAGIC = 'AURORA-SNAPSHOT/2\n';
/** Served as text so Cloudflare compresses it (it only compresses text-like types). Clients detect the format by magic. */
export const SNAPSHOT_CONTENT_TYPE = 'text/plain; charset=utf-8';
export const MAX_HEADER_BYTES = 64 * 1024;
export const MAX_ENTRIES = 32;

/** A snapshot entry with its body as the provider's bytes (worker side). */
export interface RawSnapshotEntry extends Omit<SnapshotEntry, 'body'> {
  body: Uint8Array;
}

export interface RawSnapshot {
  section: SectionId;
  fetchedAt: string;
  entries: RawSnapshotEntry[];
  failures: FetchFailure[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');
const MAGIC = encoder.encode(SNAPSHOT_MAGIC);
const NEWLINE = 0x0a;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isEntryMeta = (e: unknown): e is Record<string, unknown> =>
  isObj(e) && isStr(e.key) && isStr(e.url) && isStr(e.retrievedAt) && typeof e.status === 'number' && isObj(e.headers);
const isFailures = (v: unknown): v is FetchFailure[] => Array.isArray(v) && v.every((f) => isObj(f) && isStr(f.key) && isStr(f.reason) && isStr(f.at));

/**
 * Shape check of a legacy (schema 1, plain JSON) snapshot at the trust boundary. Bodies are left verbatim: the
 * bundle builder's provider parsers validate them and disclose anything they cannot read.
 */
export function isSnapshot(v: unknown, section: SectionId): v is Snapshot {
  return isObj(v) && v.schema === 1 && v.section === section && isStr(v.fetchedAt) &&
    Array.isArray(v.entries) && v.entries.every((e) => isEntryMeta(e) && isStr(e.body)) && isFailures(v.failures);
}

/** One Uint8Array: the header is the only thing stringified; bodies are copied, never decoded. Throws if the phone would reject it. */
export function encodeSnapshot(s: RawSnapshot): Uint8Array<ArrayBuffer> {
  if (s.entries.length > MAX_ENTRIES) throw new Error('snapshot has too many entries');
  const header = {
    schema: 2, section: s.section, fetchedAt: s.fetchedAt, failures: s.failures,
    entries: s.entries.map((e) => ({ key: e.key, url: e.url, requestBody: e.requestBody ?? null, status: e.status, retrievedAt: e.retrievedAt, headers: e.headers, bytes: e.body.byteLength })),
  };
  const line = encoder.encode(JSON.stringify(header));
  if (line.byteLength > MAX_HEADER_BYTES) throw new Error('snapshot header too large');
  const out = new Uint8Array(MAGIC.byteLength + line.byteLength + 1 + s.entries.reduce((n, e) => n + e.body.byteLength, 0));
  out.set(MAGIC, 0);
  out.set(line, MAGIC.byteLength);
  let at = MAGIC.byteLength + line.byteLength;
  out[at++] = NEWLINE;
  for (const e of s.entries) {
    out.set(e.body, at);
    at += e.body.byteLength;
  }
  return out;
}

/** The framed value's header and per-entry bodies (subarrays, not decoded), or null unless it is well formed for `section`. */
export function readFrame(bytes: Uint8Array, section: SectionId): RawSnapshot | null {
  if (bytes.byteLength < MAGIC.byteLength || MAGIC.some((b, i) => bytes[i] !== b)) return null;
  const start = MAGIC.byteLength;
  const len = bytes.subarray(start, start + MAX_HEADER_BYTES + 1).indexOf(NEWLINE);
  if (len < 0) return null;
  let h: unknown;
  try {
    h = JSON.parse(decoder.decode(bytes.subarray(start, start + len)));
  } catch {
    return null;
  }
  if (!isObj(h) || h.schema !== 2 || h.section !== section || !isStr(h.fetchedAt) || !isFailures(h.failures)) return null;
  if (!Array.isArray(h.entries) || h.entries.length > MAX_ENTRIES) return null;
  const entries: RawSnapshotEntry[] = [];
  const keys = new Set<string>();
  let at = start + len + 1;
  for (const e of h.entries as unknown[]) {
    if (!isEntryMeta(e) || !(e.requestBody === null || isStr(e.requestBody)) || keys.has(e.key as string)) return null;
    const n = e.bytes;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || at + n > bytes.byteLength) return null;
    keys.add(e.key as string);
    const { key, url, requestBody, status, retrievedAt, headers } = e as unknown as RawSnapshotEntry;
    entries.push({ key, url, requestBody, status, retrievedAt, headers, body: bytes.subarray(at, at + n) });
    at += n;
  }
  return at === bytes.byteLength ? { section, fetchedAt: h.fetchedAt, entries, failures: h.failures } : null;
}

/** The legacy in-memory snapshot as raw entries (UTF-8 encoded), for re-framing a value stored before schema 2. */
export function toRawSnapshot(s: Snapshot): RawSnapshot {
  return { section: s.section, fetchedAt: s.fetchedAt, failures: s.failures, entries: s.entries.map(({ body, ...m }) => ({ ...m, body: encoder.encode(body) })) };
}

const firstNonSpace = (b: Uint8Array) => b.find((x) => x !== 0x20 && x !== 0x09 && x !== 0x0a && x !== 0x0d);

/**
 * A stored or served snapshot (framed, or legacy plain JSON) as the in-memory `Snapshot`, or null when it is
 * neither, malformed, or for another section. Bodies are decoded as UTF-8, non-fatal, as the worker once did.
 */
export function decodeSnapshot(bytes: Uint8Array, section: SectionId): Snapshot | null {
  const raw = readFrame(bytes, section);
  if (raw) return { schema: 1, section, fetchedAt: raw.fetchedAt, failures: raw.failures, entries: raw.entries.map(({ body, ...m }) => ({ ...m, body: decoder.decode(body) })) };
  if (firstNonSpace(bytes) !== 0x7b) return null;
  try {
    const v: unknown = JSON.parse(decoder.decode(bytes));
    return isSnapshot(v, section) ? v : null;
  } catch {
    return null;
  }
}
