import { SECTION_IDS, type RequestSpec, type SectionId } from '../../../packages/bundle/src/snapshot.ts';

export const SECTIONS: readonly SectionId[] = SECTION_IDS;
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
}

export interface Bindings {
  AURORA_KV: Kv;
  ORS_API_KEY?: string;
}

/** Everything the handlers need from outside, injected so tests never touch the network or the real request builder. */
export interface Deps {
  sectionRequests: (section: SectionId, nowIso: string, points: Point[]) => RequestSpec[];
  points: Point[];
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
}

/** ISO 8601 UTC without milliseconds, as every retrievedAt in the project. */
export const isoNoMs = (d: Date) => d.toISOString().replace(/\.\d+Z$/, 'Z');
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);
