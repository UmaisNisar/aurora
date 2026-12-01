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
/** The index lists files only. Live bundles are built on the device (live/), so a "live" row is dropped. */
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
/** The stored choice for live data (not a file name, so it can never collide with one). */
export const LIVE_CHOICE = 'live';

/** A bundle file name, LIVE_CHOICE, or null (nothing chosen yet: live is tried first). */
export function loadSourceChoice(store?: KeyValueStore | null): string | null {
  return readJson(KEY, (v) => (typeof v === 'string' && (v === LIVE_CHOICE || SAFE_BUNDLE_FILE.test(v)) ? v : null), null, store);
}

export function saveSourceChoice(file: string, store?: KeyValueStore | null): boolean {
  return writeJson(KEY, file, store);
}

/** The saved choice if it is still in the index; otherwise the recorded bundle; otherwise the first. */
export function pickSource(index: readonly BundleIndexEntry[], saved: string | null): BundleIndexEntry | null {
  return index.find((e) => e.file === saved) ?? index.find((e) => e.mode === 'recorded') ?? index[0] ?? null;
}
