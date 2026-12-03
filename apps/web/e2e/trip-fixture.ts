// Test-only variants of the recorded capture for the expedition tests: an active night (every forecast Kp set to one
// value) under a clear sky, and the same night with cloud over chosen sites. Made by editing the captured provider
// bodies, then framed exactly as the Worker serves them, so the real live path (worker build, engine) runs on them.
import { readFileSync } from 'node:fs';
import { encodeSnapshot } from '../../../packages/bundle/src/snapshot-codec.ts';
import type { SectionId } from '../../../packages/bundle/src/snapshot.ts';
import { captureSnapshot } from './live-fixture.ts';

type Json = Record<string, unknown>;

function setKp(key: string, body: string, kp: number): string {
  if (key === 'gfz-kp-ensemble' || key === 'gfz-hp30-ensemble') {
    const d = JSON.parse(body) as Record<string, Record<string, unknown>>;
    for (const [col, rows] of Object.entries(d)) {
      if (col === 'Time (UTC)' || col.startsWith('prob')) continue;
      for (const k of Object.keys(rows)) rows[k] = kp;
    }
    return JSON.stringify(d);
  }
  if (key === 'swpc-kp-forecast') {
    const rows = JSON.parse(body) as Json[];
    return JSON.stringify(rows.map((r) => (r.observed === 'observed' ? r : { ...r, kp })));
  }
  if (key === 'gfz-hp30-recent') {
    const d = JSON.parse(body) as { Hp30: number[] } & Json;
    return JSON.stringify({ ...d, Hp30: d.Hp30.map(() => kp) });
  }
  return body;
}

/**
 * Cloud cover per location (index = catalog order): 100 % at the listed indices, 0 % everywhere else. With `weather`,
 * GEM temperature and wind as the Phase 5 sky request adds them (the capture predates those variables).
 */
function setSky(body: string, cloudy: readonly number[], weather?: TripNight['weather']): string {
  const locs = JSON.parse(body) as { hourly: Record<string, unknown[]> }[];
  locs.forEach((loc, i) => {
    for (const [k, v] of Object.entries(loc.hourly)) {
      if (k.startsWith('cloud_cover')) loc.hourly[k] = v.map((x) => (x === null ? null : cloudy.includes(i) ? 100 : 0));
    }
    if (weather && loc.hourly.time) {
      loc.hourly.temperature_2m_gem_seamless = loc.hourly.time.map(() => weather.tempC);
      loc.hourly.wind_speed_10m_gem_seamless = loc.hourly.time.map(() => weather.windKmh);
    }
  });
  return JSON.stringify(locs);
}

export interface TripNight {
  kp: number;
  cloudyAt?: readonly number[];
  weather?: { tempC: number; windKmh: number };
  /** A later fetch time, so the page sees a changed snapshot (LiveSync compares fetchedAt). */
  fetchedAt?: string;
}

export function tripFramed(section: SectionId, night: TripNight): Uint8Array {
  const snap = captureSnapshot(section, night.fetchedAt);
  const entries = snap.entries.map((e) => {
    let body = setKp(e.key, e.body, night.kp);
    if (e.key === 'om-forecast' || e.key === 'om-ensemble') body = setSky(body, night.cloudyAt ?? [], e.key === 'om-forecast' ? night.weather : undefined);
    return { ...e, body: new TextEncoder().encode(body) };
  });
  return encodeSnapshot({ section, fetchedAt: snap.fetchedAt, entries, failures: [] });
}

/** Index of a seed site in the capture's catalog (the order of the Open-Meteo locations). */
export function seedIndex(siteId: string): number {
  const seed = JSON.parse(readFileSync(new URL('../../../data/sites/seed-sites.json', import.meta.url), 'utf8')) as { sites: { id: string }[] };
  return seed.sites.findIndex((s) => s.id === siteId);
}
