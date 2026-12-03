import { ALL_SECTION_IDS, sectionIdsFor, sectionInfo, type RequestSpec, type SectionId, type Snapshot } from '../../../packages/bundle/src/snapshot.ts';
import { decodeSnapshot } from '../../../packages/bundle/src/snapshot-codec.ts';
import type { Deps, Kv, Point } from './types.ts';

interface Stored {
  /** A string put stays a string; a binary put is kept as a copy of its exact bytes. */
  value: string | Uint8Array;
  metadata: unknown;
  expirationTtl?: number;
}

/** In-memory Workers KV with the limits that matter here: metadata ≤ 1024 bytes, TTL ≥ 60 s. Counts operations. */
export class FakeKv implements Kv {
  readonly data = new Map<string, Stored>();
  readonly ops = { get: 0, getMeta: 0, put: 0, list: 0, delete: 0 };
  /** Keys whose value stream (getWithMetadata 'stream') was actually read, not just opened and cancelled. */
  readonly streamsRead: string[] = [];
  /** Keys whose put() throws, to simulate a failed KV write. */
  readonly failPuts = new Set<string>();

  async get(key: string): Promise<string | null> {
    this.ops.get++;
    const v = this.data.get(key)?.value ?? null;
    return typeof v === 'string' || v === null ? v : new TextDecoder().decode(v);
  }

  /** The stored value's bytes, exactly as KV would return them. */
  bytes(key: string): Uint8Array | null {
    const v = this.data.get(key)?.value;
    return v === undefined ? null : typeof v === 'string' ? new TextEncoder().encode(v) : v.slice();
  }

  getWithMetadata<M>(key: string, type: 'stream'): Promise<{ value: ReadableStream | null; metadata: M | null }>;
  getWithMetadata<M>(key: string, type: 'arrayBuffer'): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
  async getWithMetadata<M>(key: string, type: 'stream' | 'arrayBuffer'): Promise<{ value: ReadableStream | ArrayBuffer | null; metadata: M | null }> {
    this.ops.getMeta++;
    const s = this.data.get(key);
    if (!s) return { value: null, metadata: null };
    const bytes = this.bytes(key)!;
    const value = type === 'stream' ? this.lazyStream(key, bytes) : (bytes.buffer as ArrayBuffer);
    return { value, metadata: (s.metadata ?? null) as M | null };
  }

  /** A stream that records `key` only once something reads from it (highWaterMark 0: opening pulls nothing). */
  private lazyStream(key: string, bytes: Uint8Array): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      pull: (c) => {
        this.streamsRead.push(key);
        c.enqueue(bytes);
        c.close();
      },
    }, { highWaterMark: 0 });
  }

  async put(key: string, value: string | ArrayBuffer | Uint8Array, options: { expirationTtl?: number; metadata?: unknown } = {}): Promise<void> {
    this.ops.put++;
    if (this.failPuts.has(key)) throw new Error('KV put failed');
    if (options.metadata !== undefined && JSON.stringify(options.metadata).length > 1024) throw new Error('KV metadata over 1024 bytes');
    if (options.expirationTtl !== undefined && options.expirationTtl < 60) throw new Error('KV expirationTtl below 60 s');
    const stored = typeof value === 'string' ? value : value instanceof Uint8Array ? value.slice() : new Uint8Array(value.slice(0));
    this.data.set(key, { value: stored, metadata: options.metadata, expirationTtl: options.expirationTtl });
  }

  async list<M>(options: { prefix: string }): Promise<{ keys: { name: string; metadata?: M }[]; list_complete: boolean }> {
    this.ops.list++;
    const keys = [...this.data.entries()]
      .filter(([k]) => k.startsWith(options.prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, s]) => (s.metadata === undefined ? { name } : { name, metadata: s.metadata as M }));
    return { keys, list_complete: true };
  }

  async delete(key: string): Promise<void> {
    this.ops.delete++;
    this.data.delete(key);
  }

  /** The stored section decoded as the phone decodes it (framed or legacy); null when absent or unreadable. */
  snapshot(section: SectionId): Snapshot | null {
    const b = this.bytes(`snap:${section}`);
    return b && decodeSnapshot(b, section);
  }
}

export const POINTS: Point[] = [
  { id: 'on-0001', lat: 44.33489, lon: -79.32445 },
  { id: 'on-0002', lat: 45.12345, lon: -78.54321 },
];

export const META_BODY = (init: number) => JSON.stringify({ last_run_initialisation_time: init, last_run_availability_time: init + 25_000 });

/** The sections of the two-point test catalog: one shard, the six ids from before sharding. */
export const SECTIONS = sectionIdsFor(POINTS.length);

/**
 * A small fixed request set per section, standing in for @aurora/bundle's sectionRequests. Later shards ask the same
 * keys at URLs ending in their shard number (".../forecast/2").
 */
export function fakeRequests(section: SectionId): RequestSpec[] {
  const { kind, shard, year } = sectionInfo(section);
  const specs = baseRequests(kind, year);
  return shard ? specs.map((r) => ({ ...r, url: `${r.url}/${shard + 1}` })) : specs;
}

function baseRequests(kind: ReturnType<typeof sectionInfo>['kind'], year: number): RequestSpec[] {
  switch (kind) {
    case 'space':
      return [
        { key: 'swpc-kp-forecast', url: 'https://swpc.test/kp.json', estimatedCost: 0 },
        { key: 'gfz-kp-ensemble', url: 'https://gfz.test/ens.json', estimatedCost: 0 },
      ];
    case 'sky':
      return [
        { key: 'om-meta-ncep_gfs013', url: 'https://om.test/meta/gfs', estimatedCost: 0 },
        { key: 'om-forecast', url: 'https://om.test/forecast', estimatedCost: 31, form: { latitude: '44.33,45.12', longitude: '-79.32,-78.54' } },
      ];
    case 'ens':
      return [
        { key: 'om-meta-ecmwf_ifs025_ensemble', url: 'https://om.test/meta/ens', estimatedCost: 0 },
        { key: 'om-ensemble', url: 'https://om.test/ensemble', estimatedCost: 158.1, form: { latitude: '44.33,45.12', longitude: '-79.32,-78.54' } },
      ];
    case 'clim': {
      const y = 2023 + year;
      return [{ key: `om-clim-era5-${y}`, url: `https://om.test/era5/${y}`, estimatedCost: 31, form: { start_date: `${y}-11-01` } }];
    }
  }
}

export type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** Deps with a stubbed fetch: `routes[url]` answers, anything else is a network error. Records calls and log lines. */
export function makeDeps(routes: Record<string, Route>, now = new Date('2026-11-30T05:10:00Z')) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const logs: string[] = [];
  const deps: Deps = {
    sectionRequests: (section) => fakeRequests(section),
    points: POINTS,
    sections: SECTIONS,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const r = routes[url];
      if (!r) throw new TypeError('fetch failed');
      return r(url, init);
    },
    now: () => now,
    log: (line) => logs.push(line),
  };
  return { deps, calls, logs };
}

export const ok = (body: string, headers: Record<string, string> = {}) => () => new Response(body, { status: 200, headers });

/** Every request in `fakeRequests` answering 200 with a recognisable body; the ensemble meta names run `init`. */
export function allOk(init = 1_764_460_800): Record<string, Route> {
  const routes: Record<string, Route> = {};
  for (const s of ALL_SECTION_IDS) {
    for (const r of fakeRequests(s)) {
      routes[r.url] = r.key.startsWith('om-meta')
        ? ok(META_BODY(init))
        : ok(`{"key":"${r.key}"}`, r.estimatedCost > 0 ? { 'x-ratelimit-cost': String(r.estimatedCost), 'cf-ray': 'internal-123', 'content-type': 'application/json' } : { 'last-modified': 'Sun, 30 Nov 2026 04:00:00 GMT' });
    }
  }
  return routes;
}
