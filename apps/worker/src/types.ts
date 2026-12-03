import type { RequestSpec, SectionId } from '../../../packages/bundle/src/snapshot.ts';

export const snapKey = (section: SectionId) => `snap:${section}`;

/** A forecast site as the request builder and the routing matrix see it. */
export interface Point {
  id: string;
  lat: number;
  lon: number;
}

/** The part of Workers KV this Worker uses. KVNamespace satisfies it; tests use an in-memory fake. */
export interface Kv {
  get(key: string): Promise<string | null>;
  getWithMetadata<M>(key: string, type: 'stream'): Promise<{ value: ReadableStream | null; metadata: M | null }>;
  getWithMetadata<M>(key: string, type: 'arrayBuffer'): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
  put(key: string, value: string | ArrayBuffer | Uint8Array, options?: { expirationTtl?: number; metadata?: unknown }): Promise<void>;
  list<M>(options: { prefix: string; cursor?: string }): Promise<{ keys: { name: string; metadata?: M }[]; list_complete: boolean; cursor?: string }>;
  delete(key: string): Promise<void>;
}

export interface Bindings {
  AURORA_KV: Kv;
  ORS_API_KEY?: string;
  /** Web Push (RFC 8292): public key var (base64url, not a secret), private key secret, contact subject var. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** The app's https origin, opened by a notification tap (var). */
  APP_URL?: string;
  /** Bearer token for /v1/admin/* (secret). Unset → admin endpoints deny everything. */
  ADMIN_TOKEN?: string;
  /** Optional secret: when set, POST /v1/devices requires it as a Bearer token. Unset → open registration. */
  REGISTRATION_CODE?: string;
}

/** Everything the handlers need from outside, injected so tests never touch the network or the real request builder. */
export interface Deps {
  sectionRequests: (section: SectionId, nowIso: string, points: Point[]) => RequestSpec[];
  /** The live catalog's forecast sites, in catalog order (point shards are cut from this order). */
  points: Point[];
  /** The sections those points use (sectionIdsFor(points.length)). */
  sections: readonly SectionId[];
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  now: () => Date;
  log: (line: string) => void;
}

/**
 * KV metadata stored with each `snap:<section>` value (Workers KV caps it at 1024 bytes serialised), so
 * `/v1/status` and the scheduler read state with no need to download or parse the multi-MB value.
 */
export interface SnapMeta {
  v: 1;
  /** Snapshot.fetchedAt */
  at: string;
  /** [key, retrievedAt, status] per entry. */
  e: [string, string, number][];
  /** [key, short reason] per failure (may be trimmed to fit; `nf` is the true count). */
  f: [string, string][];
  nf: number;
  /** ens only: the stored ensemble meta's last_run_initialisation_time, so a run can tell "no new run" without reading the value. */
  r?: number;
  /** Open-Meteo sections: sitesHash of the shard's points the batches were requested for. */
  p?: string;
}

/** Short FNV-1a hash of the site ids and coordinates, so cached drive times miss when the site list
 * changes, and a stored point shard is refetched when its points change (SnapMeta.p). */
export function sitesHash(points: readonly { id: string; lat: number; lon: number }[]): string {
  let h = 0x811c9dc5;
  for (const ch of points.map((p) => `${p.id},${p.lat},${p.lon}`).join(';')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** ISO 8601 UTC without milliseconds, as every retrievedAt in the project. */
export const isoNoMs = (d: Date) => d.toISOString().replace(/\.\d+Z$/, 'Z');
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);
