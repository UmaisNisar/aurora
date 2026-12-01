import { useEffect, useState } from 'react';
import { formatDuration, haversineKm, roundToCell, type DriveEstimate, type EvaluateOptions, type LatLon, type Site } from '@aurora/core';
import { readJson, writeJson, type KeyValueStore } from '../lib/storage.ts';

/**
 * Road drive times (opt-in). The only thing sent is the nearest 0.05° grid point (about 5 km) from core's
 * roundToCell, never the start point itself. The server accepts exactly these points (apps/worker parseCell).
 */

/** "43.65,-79.40" for any start point near Toronto. */
export function driveCell(p: LatLon): string {
  const c = roundToCell(p);
  return `${c.lat.toFixed(2)},${c.lon.toFixed(2)}`;
}

export interface DriveTimes {
  cell: string;
  computedAt: string;
  /** Minutes per site id; null where routing found no road. */
  minutes: Record<string, number | null>;
  /** The provider's required credit line, shown while routed times are used. */
  attribution: string | null;
}

export const ORS_CREDIT = '© openrouteservice.org by HeiGIT | Map data © OpenStreetMap contributors';

/**
 * Routed minutes for the engine (core evaluate opts.drive). A site without a routed value (null or not in
 * the answer) gets null, so the engine uses its straight-line estimate: nothing is filled in.
 * The minutes are from the 0.05° grid point, not the exact start point; distanceKm is straight-line.
 */
export function routedDrive(times: DriveTimes, origin: LatLon): NonNullable<EvaluateOptions['drive']> {
  return (site: Site): DriveEstimate | null => {
    const m = times.minutes[site.id];
    if (m === undefined || m === null) return null;
    return {
      minutes: m,
      method: 'routing',
      label: `≈${formatDuration(Math.max(5, Math.round(m / 5) * 5))} by road (openrouteservice)`,
      distanceKm: Math.round(haversineKm(origin, site) * 10) / 10,
    };
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates a /v1/drive-times answer (a trust boundary). */
export function parseDriveTimes(v: unknown, cell: string): DriveTimes | null {
  if (!isObj(v) || v.cell !== cell || typeof v.computedAt !== 'string' || !isObj(v.minutes)) return null;
  const minutes: Record<string, number | null> = {};
  for (const [id, m] of Object.entries(v.minutes)) {
    if (m !== null && (typeof m !== 'number' || !Number.isFinite(m) || m < 0)) return null;
    minutes[id] = m;
  }
  return { cell, computedAt: v.computedAt, minutes, attribution: typeof v.attribution === 'string' ? v.attribution.slice(0, 200) : null };
}

const KEY = 'aurora.drive.v1';
const MAX_CELLS = 20;
/** Same lifetime as the server's cache: roads and closures change, so an answer is not kept forever. */
export const DRIVE_MAX_AGE_MS = 30 * 24 * 3_600_000;

/** Usable only within 30 days of computedAt and only for exactly the current site list. */
export function usableDriveTimes(dt: DriveTimes, siteIds: readonly string[], nowMs: number): boolean {
  const at = Date.parse(dt.computedAt);
  const ids = Object.keys(dt.minutes);
  return !Number.isNaN(at) && nowMs - at < DRIVE_MAX_AGE_MS && ids.length === siteIds.length && siteIds.every((id) => id in dt.minutes);
}

/** A usable answer kept on this device for `cell`; an expired or mismatched one is deleted. */
export function cachedDriveTimes(cell: string, siteIds: readonly string[], nowMs: number, store?: KeyValueStore | null): DriveTimes | null {
  const all = readJson<Record<string, unknown>>(KEY, (v) => (isObj(v) ? v : {}), {}, store);
  if (!(cell in all)) return null;
  const dt = parseDriveTimes(all[cell], cell);
  if (dt && usableDriveTimes(dt, siteIds, nowMs)) return dt;
  delete all[cell];
  writeJson(KEY, all, store);
  return null;
}

export function saveDriveTimes(dt: DriveTimes, store?: KeyValueStore | null): void {
  const all = readJson<Record<string, unknown>>(KEY, (v) => (isObj(v) ? v : {}), {}, store);
  delete all[dt.cell];
  const kept = Object.entries(all).slice(-(MAX_CELLS - 1));
  writeJson(KEY, Object.fromEntries([...kept, [dt.cell, dt]]), store);
}

export type DriveTimesState = { status: 'off' } | { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; times: DriveTimes };

export const DRIVE_UNAVAILABLE = 'Road drive times unavailable; using straight-line estimates.';
/** Shown while routed minutes are in use; carries the provider's credit line. */
export const driveInUse = (t: DriveTimes) => `Using road drive times. ${t.attribution ?? ORS_CREDIT}`;

/** The ids in data/bundles/sites.json, the list the server routes to. Loaded once, retried after a failure. */
let siteIds: Promise<string[]> | null = null;
function currentSiteIds(): Promise<string[]> {
  siteIds ??= fetch(`${import.meta.env.BASE_URL}data/bundles/sites.json`, { headers: { Accept: 'application/json' } })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((v: unknown) => {
      const sites = isObj(v) && Array.isArray(v.sites) ? v.sites : null;
      if (!sites || !sites.every((s) => isObj(s) && typeof s.id === 'string')) throw new Error('sites.json malformed');
      return sites.map((s) => (s as { id: string }).id);
    });
  siteIds.catch(() => { siteIds = null; });
  return siteIds;
}

/**
 * The cell goes in a POST body, not the URL: request URLs end up in server logs, a body does not.
 * Never cached by the service worker (it only handles GET).
 */
export const requestDriveTimes = (cell: string, signal: AbortSignal) =>
  fetch('/v1/drive-times', { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ cell }) });

/** Off unless the user switched it on and has a start point. Nothing is requested while off. */
export function useDriveTimes(origin: LatLon | null, enabled: boolean): DriveTimesState {
  const cell = enabled && origin ? driveCell(origin) : null;
  const [state, setState] = useState<{ cell: string; s: DriveTimesState } | null>(null);
  useEffect(() => {
    if (!cell) return;
    setState({ cell, s: { status: 'loading' } });
    const ac = new AbortController();
    const done = (s: DriveTimesState) => !ac.signal.aborted && setState({ cell, s });
    currentSiteIds()
      .then(async (ids) => {
        const hit = cachedDriveTimes(cell, ids, Date.now());
        if (hit) return done({ status: 'ready', times: hit });
        const res = await requestDriveTimes(cell, ac.signal);
        const dt = res.ok ? parseDriveTimes(await res.json(), cell) : null;
        // An answer for another site list would leave some sites routed and others not: not used.
        if (!dt || !usableDriveTimes(dt, ids, Date.now())) return done({ status: 'unavailable' });
        saveDriveTimes(dt);
        done({ status: 'ready', times: dt });
      })
      .catch(() => done({ status: 'unavailable' }));
    return () => ac.abort();
  }, [cell]);
  if (!cell) return { status: 'off' };
  return state?.cell === cell ? state.s : { status: 'loading' };
}
