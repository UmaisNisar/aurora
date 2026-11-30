import { useCallback, useEffect, useMemo, useState } from 'react';
import { evaluate, type Bundle, type EvaluationResult, type TripPrefs } from '@aurora/core';
import { toTripPrefs, type PrefsState } from '../prefs/prefs.ts';
import { LIVE_MESSAGE, validateBundle } from './validate.ts';
import { loadSourceChoice, parseIndex, pickSource, saveSourceChoice, type BundleIndexEntry } from '../state/source.ts';

/**
 * The single seam between the UI and data: load data/bundles/index.json, fetch the chosen bundle,
 * run the @aurora/core engine with the user's prefs. Only bundle files are fetched; the start point
 * never leaves the device (the engine runs here). Nothing here may invent forecasts or sites.
 */
export type AppData =
  | { status: 'loading' }
  | { status: 'no-data'; bundle: Bundle | null }
  | { status: 'error'; message: string }
  | { status: 'ready'; bundle: Bundle; result: EvaluationResult };

export interface DataSources {
  index: readonly BundleIndexEntry[];
  selected: BundleIndexEntry | null;
  select: (file: string) => void;
}

const BASE = `${import.meta.env.BASE_URL}data/bundles/`;
class DataError extends Error {}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new DataError(`The data file could not be loaded (HTTP ${res.status}).`);
  return res.json();
}

const bundleCache = new Map<string, Bundle>();
const evalCache = new Map<string, EvaluationResult>();

/** evaluate(), memoised on (bundleId, prefs). Recorded/replay bundles are judged at their referenceNow. */
export function evaluateMemo(bundle: Bundle, prefs: TripPrefs): EvaluationResult {
  const key = `${bundle.bundleId}|${JSON.stringify(prefs)}`;
  const hit = evalCache.get(key);
  if (hit) return hit;
  const now = bundle.mode === 'live' ? new Date() : new Date(bundle.referenceNow);
  const result = evaluate(bundle, prefs, now);
  evalCache.set(key, result);
  if (evalCache.size > 8) evalCache.delete(evalCache.keys().next().value ?? key);
  return result;
}

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; value: T };
const message = (e: unknown) => (e instanceof DataError ? e.message : 'The data file could not be loaded.');

export function useAppData(prefs: PrefsState): { data: AppData; sources: DataSources } {
  const [index, setIndex] = useState<Load<BundleIndexEntry[]>>({ status: 'loading' });
  const [choice, setChoice] = useState<string | null>(loadSourceChoice);
  const [bundle, setBundle] = useState<Load<Bundle> & { file?: string }>({ status: 'loading' });

  useEffect(() => {
    const ac = new AbortController();
    getJson(`${BASE}index.json`, ac.signal)
      .then((raw) => {
        const entries = parseIndex(raw);
        const liveOnly = Array.isArray(raw) && raw.some((r: unknown) => typeof r === 'object' && r !== null && (r as { mode?: unknown }).mode === 'live');
        setIndex(entries.length ? { status: 'ready', value: entries } : { status: 'error', message: liveOnly ? LIVE_MESSAGE : 'No recorded or replay data is available.' });
      })
      .catch((e: unknown) => !ac.signal.aborted && setIndex({ status: 'error', message: message(e) }));
    return () => ac.abort();
  }, []);

  const entries = index.status === 'ready' ? index.value : [];
  const selected = pickSource(entries, choice);
  const file = selected?.file ?? null;

  useEffect(() => {
    if (!file) return;
    const cached = bundleCache.get(file);
    if (cached) {
      setBundle({ status: 'ready', value: cached, file });
      return;
    }
    setBundle({ status: 'loading', file });
    const ac = new AbortController();
    getJson(BASE + file, ac.signal)
      .then((raw) => {
        const check = validateBundle(raw);
        if (!check.ok) {
          console.warn(`Bundle ${file} rejected: ${check.reason}`);
          throw new DataError(check.message);
        }
        bundleCache.set(file, check.bundle);
        setBundle({ status: 'ready', value: check.bundle, file });
      })
      .catch((e: unknown) => !ac.signal.aborted && setBundle({ status: 'error', message: message(e), file }));
    return () => ac.abort();
  }, [file]);

  const select = useCallback((f: string) => {
    setChoice(f);
    saveSourceChoice(f);
  }, []);

  const trip = useMemo(() => toTripPrefs(prefs), [prefs]);
  const data = useMemo<AppData>(() => {
    if (index.status === 'error') return { status: 'error', message: index.message };
    if (index.status === 'loading' || bundle.file !== file || bundle.status === 'loading') return { status: 'loading' };
    if (bundle.status === 'error') return { status: 'error', message: bundle.message };
    if (!trip) return { status: 'no-data', bundle: bundle.value };
    try {
      return { status: 'ready', bundle: bundle.value, result: evaluateMemo(bundle.value, trip) };
    } catch (e) {
      console.error('evaluate failed', e);
      return { status: 'error', message: "The forecast engine couldn't evaluate this data." };
    }
  }, [index, bundle, file, trip]);

  return { data, sources: { index: entries, selected, select } };
}
