import { useEffect, useMemo, useReducer, useState } from 'react';
import { parseIndex, parseTile, type Candidate, type CandidateIndex } from './candidates.ts';

const BASE = `${import.meta.env.BASE_URL}data/`;

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Loaded once; a failure is forgotten so the next use retries. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => {
    p ??= load();
    p.catch(() => { p = null; });
    return p;
  };
}

const loadIndex = once(async () => {
  const idx = parseIndex(await getJson(`${BASE}candidates/index.json`));
  if (!idx) throw new Error('candidate index malformed');
  return idx;
});

/** The live catalog's site names, for stops whose site is not in the loaded data. */
const loadCatalogNames = once(async () => {
  const raw = await getJson(`${BASE}bundles/sites.json`);
  const sites = typeof raw === 'object' && raw !== null && Array.isArray((raw as { sites?: unknown }).sites) ? (raw as { sites: unknown[] }).sites : [];
  const names = new Map<string, string>();
  for (const s of sites) {
    if (typeof s === 'object' && s !== null && typeof (s as { id?: unknown }).id === 'string' && typeof (s as { name?: unknown }).name === 'string') {
      names.set((s as { id: string }).id, (s as { name: string }).name);
    }
  }
  return names;
});

/** Tiles kept for the session (synchronously readable, so dots never blink when the view moves). */
const loaded = new Map<string, Candidate[]>();
const inFlight = new Map<string, Promise<void>>();
const failed = new Set<string>();

function loadTile(file: string): Promise<void> {
  let p = inFlight.get(file);
  if (!p) {
    p = getJson(`${BASE}candidates/${file}`)
      .then((raw) => {
        loaded.set(file, parseTile(raw));
        failed.delete(file);
      })
      .catch(() => { failed.add(file); })
      .finally(() => inFlight.delete(file));
    inFlight.set(file, p);
  }
  return p;
}

export type IndexState = { status: 'loading' } | { status: 'ready'; index: CandidateIndex } | { status: 'error' };

export function useCandidateIndex(): IndexState {
  const [state, setState] = useState<IndexState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    loadIndex().then((index) => live && setState({ status: 'ready', index }), () => live && setState({ status: 'error' }));
    return () => { live = false; };
  }, []);
  return state;
}

export interface TilesState {
  /** Stops from the requested tiles that have arrived (in request order). */
  candidates: Candidate[];
  pending: boolean;
  failed: boolean;
}

/** Loads the given tile files (each once per session) and returns what has arrived. */
export function useTiles(files: readonly string[]): TilesState {
  const key = files.join(',');
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let live = true;
    const missing = key ? key.split(',').filter((f) => !loaded.has(f)) : [];
    for (const f of missing) void loadTile(f).then(() => live && bump());
    return () => { live = false; };
  }, [key]);
  return useMemo(() => {
    const list = key ? key.split(',') : [];
    return {
      candidates: list.flatMap((f) => loaded.get(f) ?? []),
      pending: list.some((f) => !loaded.has(f) && !failed.has(f)),
      failed: list.some((f) => !loaded.has(f) && failed.has(f)),
    };
    // tick: a tile arrived or failed.
  }, [key, tick]);
}

/** Site names from the live catalog, loaded only while `enabled`. */
export function useCatalogNames(enabled: boolean): ReadonlyMap<string, string> | null {
  const [names, setNames] = useState<ReadonlyMap<string, string> | null>(null);
  useEffect(() => {
    if (!enabled || names) return;
    let live = true;
    loadCatalogNames().then((n) => live && setNames(n), () => undefined);
    return () => { live = false; };
  }, [enabled, names]);
  return names;
}
