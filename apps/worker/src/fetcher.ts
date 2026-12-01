import type { RequestSpec } from '../../../packages/bundle/src/snapshot.ts';
import type { RawSnapshotEntry } from '../../../packages/bundle/src/snapshot-codec.ts';
import { isoNoMs, type Deps } from './types.ts';

/** Same allowlist as scripts/lib/raw-store.ts (KEPT_HEADERS): issue time and Open-Meteo's rate-limit bookkeeping. */
export const KEPT_HEADERS = ['last-modified', 'x-ratelimit-cost', 'x-ratelimit-remaining', 'content-type'];
export const TIMEOUT_MS = 20_000;
/** The largest real response (ERA5 climatology, 31 sites) is ~0.75 MB; KV values may be up to 25 MiB. */
export const MAX_BODY_BYTES = 6 * 1024 * 1024;

export type FetchOutcome = { ok: true; entry: RawSnapshotEntry } | { ok: false; reason: string };

/** One provider request, kept verbatim (body as bytes, never decoded). Never throws; failures come back as a short reason (no bodies). */
export async function fetchEntry(spec: RequestSpec, deps: Pick<Deps, 'fetch' | 'now'>): Promise<FetchOutcome> {
  const requestBody = spec.form ? new URLSearchParams(spec.form).toString() : null;
  const retrievedAt = isoNoMs(deps.now());
  let res: Response;
  try {
    res = await deps.fetch(spec.url, {
      method: requestBody === null ? 'GET' : 'POST',
      headers: {
        'user-agent': 'aurora-worker (non-commercial research)',
        ...(requestBody === null ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
      },
      body: requestBody ?? undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, reason: (err as Error).name === 'TimeoutError' ? 'timeout' : 'network error' };
  }
  if (res.status !== 200) {
    await res.body?.cancel();
    return { ok: false, reason: `HTTP ${res.status}` };
  }
  const body = await readCappedBytes(res, MAX_BODY_BYTES);
  if (body === null) return { ok: false, reason: 'body over size cap' };
  const headers: Record<string, string> = {};
  for (const h of KEPT_HEADERS) {
    const v = res.headers.get(h);
    if (v !== null) headers[h] = v;
  }
  return { ok: true, entry: { key: spec.key, url: spec.url, requestBody, status: res.status, retrievedAt, headers, body } };
}

/** A response's or request's body as bytes, or null once it passes `cap` bytes (stops reading there). */
export async function readCappedBytes(res: { headers: Headers; body: ReadableStream<Uint8Array> | null }, cap: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return new Uint8Array(0);
  // One native read, no per-chunk JavaScript: a chunk-by-chunk reader loop cost ~20–35 ms of CPU per MB on
  // Workers (measured 2026-11-30). Providers send chunked bodies with no content-length, so the cap is checked
  // after reading: a provider sending far more than the cap fails that run, and the previous entry is kept.
  const bytes = new Uint8Array(await new Response(res.body).arrayBuffer());
  return bytes.byteLength > cap ? null : bytes;
}

/** A small body (a client request, an ORS reply) as text, or null once it passes `cap` bytes. */
export async function readCapped(res: { headers: Headers; body: ReadableStream<Uint8Array> | null }, cap: number): Promise<string | null> {
  const bytes = await readCappedBytes(res, cap);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}
