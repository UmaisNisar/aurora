import type { BundleMode } from '@aurora/core';
import { readJson, writeJson, type KeyValueStore } from '../lib/storage.ts';

/** One row of data/bundles/index.json. */
export interface BundleIndexEntry {
  file: string;
  mode: BundleMode;
  label: string;
  referenceNow: string;
  summary: string;
}

/** Flat file names only: the same rule the dev server and service worker use. */
export const SAFE_BUNDLE_FILE = /^[\w.-]+\.json$/;
/** Live rows are dropped until Phase 2 (the app says so); only recorded and replay data load. */
const MODES: readonly BundleMode[] = ['recorded', 'replay'];

/** Validates the fetched index (a trust boundary). Invalid rows are dropped, not repaired. */
export function parseIndex(raw: unknown): BundleIndexEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r): BundleIndexEntry[] => {
    if (typeof r !== 'object' || r === null) return [];
    const o = r as Record<string, unknown>;
    const ok =
      typeof o.file === 'string' && SAFE_BUNDLE_FILE.test(o.file) && MODES.includes(o.mode as BundleMode) &&
      typeof o.label === 'string' && typeof o.summary === 'string' && typeof o.referenceNow === 'string';
    return ok ? [{ file: o.file as string, mode: o.mode as BundleMode, label: o.label as string, referenceNow: o.referenceNow as string, summary: o.summary as string }] : [];
  });
}

const KEY = 'aurora.source.v1';

export function loadSourceChoice(store?: KeyValueStore | null): string | null {
  return readJson(KEY, (v) => (typeof v === 'string' && SAFE_BUNDLE_FILE.test(v) ? v : null), null, store);
}

export function saveSourceChoice(file: string, store?: KeyValueStore | null): boolean {
  return writeJson(KEY, file, store);
}

/** The saved choice if it is still in the index; otherwise the recorded bundle; otherwise the first. */
export function pickSource(index: readonly BundleIndexEntry[], saved: string | null): BundleIndexEntry | null {
  return index.find((e) => e.file === saved) ?? index.find((e) => e.mode === 'recorded') ?? index[0] ?? null;
}
