import { useCallback, useEffect, useMemo, useState } from 'react';
import { evaluate, type Bundle, type EvaluateOptions, type EvaluationResult, type TripPrefs } from '@aurora/core';
import { toTripPrefs, type PrefsState } from '../prefs/prefs.ts';
import { validateBundle } from './validate.ts';
import { LIVE_CHOICE, loadSourceChoice, parseIndex, pickSource, saveSourceChoice, type BundleIndexEntry } from '../state/source.ts';
import { useLive, type LiveState } from '../live/useLive.ts';
import { routedDrive, type DriveTimes } from '../live/driveTimes.ts';

/** Engine options plus a key naming them, for the evaluation cache. */
export interface EvalExtras { key: string; opts: EvaluateOptions }
const NO_EXTRAS: EvalExtras = { key: 'straight', opts: {} };

/**
 * The single seam between the UI and data: live (built on the device from server snapshots, the
 * default) or a recorded/replay file from data/bundles/index.json, evaluated by the @aurora/core engine
 * with the user's prefs. The start point never leaves the device (the engine runs here; road drive
 * times are separate and opt-in). Nothing here may invent forecasts or sites.
 */
export type AppData =
  | { status: 'loading' }
  | { status: 'no-data'; bundle: Bundle | null }
  | { status: 'error'; message: string }
  | { status: 'ready'; bundle: Bundle; result: EvaluationResult };

export interface DataSources {
  index: readonly BundleIndexEntry[];
  /** The file shown, or null while live is shown (or loading). */
  selected: BundleIndexEntry | null;
  /** LIVE_CHOICE or a file name: what the picker marks as chosen. */
  selectedKey: string | null;
  /** File name or LIVE_CHOICE. Choosing live again retries it after a failure. */
  select: (key: string) => void;
  live: LiveState;
  /** Why recorded data is shown although live was wanted; null otherwise. */
  liveFallback: string | null;
}

const BASE = `${import.meta.env.BASE_URL}data/bundles/`;
class DataError extends Error {}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new DataError(`The data file could not be loaded (HTTP ${res.status}).`);
  return res.json();
}

const bundleCache = new Map<string, Bundle>();
/**
 * One number per bundle object. Every live build arrives from the worker as a new object, so two builds
 * with the same bundleId (same minute, e.g. a clim-only rebuild) never share a cached evaluation.
 */
const buildIds = new WeakMap<Bundle, number>();
let nextBuildId = 0;
const buildIdOf = (b: Bundle) => {
  let id = buildIds.get(b);
  if (id === undefined) buildIds.set(b, (id = ++nextBuildId));
  return id;
};
const evalCache = new Map<string, EvaluationResult>();

/**
 * evaluate(), memoised on (bundleId, prefs, now). Recorded/replay bundles are judged at their
 * referenceNow; live ones at `liveNowMs` (live/now.ts), which advances every minute.
 */
export function evaluateMemo(bundle: Bundle, prefs: TripPrefs, liveNowMs?: number, extras: EvalExtras = NO_EXTRAS): EvaluationResult {
  const now = bundle.mode === 'live' ? new Date(liveNowMs ?? Date.now()) : new Date(bundle.referenceNow);
  const key = `${bundle.bundleId}|${bundle.issuedAt}|#${buildIdOf(bundle)}|${JSON.stringify(prefs)}|${now.getTime()}|${extras.key}`;
  const hit = evalCache.get(key);
  if (hit) return hit;
  const result = evaluate(bundle, prefs, now, extras.opts);
  evalCache.set(key, result);
  if (evalCache.size > 8) evalCache.delete(evalCache.keys().next().value ?? key);
  return result;
}

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; value: T };
const message = (e: unknown) => (e instanceof DataError ? e.message : 'The data file could not be loaded.');

/** `driveTimes`: the opt-in road drive-time answer for the current cell, or null (straight-line). */
export function useAppData(prefs: PrefsState, driveTimes: DriveTimes | null = null): { data: AppData; sources: DataSources } {
  const [index, setIndex] = useState<Load<BundleIndexEntry[]>>({ status: 'loading' });
  const [choice, setChoice] = useState<string | null>(loadSourceChoice);
  const [bundle, setBundle] = useState<Load<Bundle> & { file?: string }>({ status: 'loading' });

  useEffect(() => {
    const ac = new AbortController();
    getJson(`${BASE}index.json`, ac.signal)
      .then((raw) => {
        const entries = parseIndex(raw);
        setIndex(entries.length ? { status: 'ready', value: entries } : { status: 'error', message: 'No recorded or replay data is available.' });
      })
      .catch((e: unknown) => !ac.signal.aborted && setIndex({ status: 'error', message: message(e) }));
    return () => ac.abort();
  }, []);

  // Live is tried first unless a file was chosen; if it can't load, the recorded entry is shown instead.
  const [liveAttempt, setLiveAttempt] = useState(0);
  const liveWanted = choice === null || choice === LIVE_CHOICE;
  const live = useLive(liveWanted, liveAttempt);
  const showLive = liveWanted && live.status !== 'unavailable';
  const entries = index.status === 'ready' ? index.value : [];
  const selected = showLive ? null : pickSource(entries, liveWanted ? null : choice);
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

  const select = useCallback((key: string) => {
    if (key === LIVE_CHOICE) setLiveAttempt((n) => n + 1);
    setChoice(key);
    saveSourceChoice(key);
  }, []);

  const trip = useMemo(() => toTripPrefs(prefs), [prefs]);
  const extras = useMemo<EvalExtras>(() => (driveTimes && trip
    ? { key: `road:${driveTimes.cell}@${driveTimes.computedAt}`, opts: { drive: routedDrive(driveTimes, trip.origin) } }
    : NO_EXTRAS), [driveTimes, trip]);
  const data = useMemo<AppData>(() => {
    if (showLive) {
      if (live.status !== 'ready') return { status: 'loading' };
      if (!trip) return { status: 'no-data', bundle: live.bundle };
      try {
        return { status: 'ready', bundle: live.bundle, result: evaluateMemo(live.bundle, trip, live.engineNowMs, extras) };
      } catch (e) {
        console.error('evaluate failed', e);
        return { status: 'error', message: "The forecast engine couldn't evaluate this data." };
      }
    }
    if (index.status === 'error') return { status: 'error', message: index.message };
    if (index.status === 'loading' || bundle.file !== file || bundle.status === 'loading') return { status: 'loading' };
    if (bundle.status === 'error') return { status: 'error', message: bundle.message };
    if (!trip) return { status: 'no-data', bundle: bundle.value };
    try {
      return { status: 'ready', bundle: bundle.value, result: evaluateMemo(bundle.value, trip, undefined, extras) };
    } catch (e) {
      console.error('evaluate failed', e);
      return { status: 'error', message: "The forecast engine couldn't evaluate this data." };
    }
  }, [showLive, live, index, bundle, file, trip, extras]);

  const liveFallback = liveWanted && live.status === 'unavailable' ? live.message : null;
  const selectedKey = showLive ? LIVE_CHOICE : file;
  return { data, sources: { index: entries, selected, selectedKey, select, live, liveFallback } };
}
