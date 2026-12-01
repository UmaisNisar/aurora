// Where the builder reads provider responses from. Node: RawStore (scripts/lib/raw-store.ts, a capture
// folder on disk). Phone/Worker/tests: SnapshotSource (the section snapshots the server stores).
import type { RawResponse } from '../../providers/src/index.ts';
import type { Snapshot, SnapshotEntry } from './snapshot.ts';

export interface RawEntryInfo {
  key: string;
  retrievedAt: string;
  status: number;
}

export interface RawSource {
  /** Shown in error messages (a folder path, or "live snapshots"). */
  readonly name: string;
  readonly entries: readonly RawEntryInfo[];
  /** The response saved under `key`, verbatim, or null if there is none. */
  load(key: string): RawResponse | null;
  /** Why `key` has no response, for the "Missing: …" disclosure. Default: "not captured". */
  missingReason?(key: string): string;
}

/** The only response headers worth storing: Last-Modified (GFZ issue time) and Open-Meteo's cost bookkeeping. */
export const KEPT_HEADERS = ['last-modified', 'x-ratelimit-cost', 'x-ratelimit-remaining', 'content-type'] as const;

/** A fetched response as a snapshot entry, verbatim apart from dropping headers nothing reads. */
export function toSnapshotEntry(key: string, raw: RawResponse): SnapshotEntry {
  const headers: Record<string, string> = {};
  for (const h of KEPT_HEADERS) if (raw.headers[h] !== undefined) headers[h] = raw.headers[h];
  return { key, url: raw.url, requestBody: raw.requestBody, status: raw.status, retrievedAt: raw.retrievedAt, headers, body: raw.body };
}

/** Live snapshots as a RawSource. Each entry keeps its own retrievedAt, so a stale one ages honestly. */
export class SnapshotSource implements RawSource {
  readonly name = 'live snapshots';
  readonly entries: SnapshotEntry[];
  private readonly byKey = new Map<string, SnapshotEntry>();
  private readonly failures = new Map<string, { reason: string; at: string }>();
  private readonly rejected = new Map<string, string>();

  constructor(snapshots: readonly Snapshot[]) {
    for (const s of snapshots) {
      for (const e of s.entries) this.byKey.set(e.key, e);
      for (const f of s.failures) this.failures.set(f.key, { reason: f.reason, at: f.at });
    }
    this.entries = [...this.byKey.values()];
  }

  /** Stop using an entry (e.g. requested for another site list) and say why. */
  reject(key: string, reason: string): void {
    this.rejected.set(key, reason);
  }

  /** The latest failed fetch of `key`, if the snapshot recorded one. */
  failure(key: string): { reason: string; at: string } | null {
    return this.failures.get(key) ?? null;
  }

  load(key: string): RawResponse | null {
    const e = this.byKey.get(key);
    if (!e || this.rejected.has(key)) return null;
    const { key: _key, ...raw } = e;
    return raw;
  }

  missingReason(key: string): string {
    const rejected = this.rejected.get(key);
    if (rejected) return rejected;
    const f = this.failures.get(key);
    return f ? `latest fetch failed: ${f.reason} at ${f.at}` : 'not fetched';
  }
}
