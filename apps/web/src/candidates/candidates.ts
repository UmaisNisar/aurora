import type { AccessStatus } from '@aurora/core';
import { safeHref } from '../lib/url.ts';

/**
 * Candidate stops: mapped public places (parking, viewpoints, beaches, boat launches…) built offline from
 * OpenStreetMap by pipelines/destinations. A stop has no forecast of its own: it uses the forecast of its
 * forecast site (`site`). The UI never presents one as a recommended destination.
 */
export interface Candidate {
  id: string;
  name: string | null;
  kind: string;
  lat: number;
  lon: number;
  /** Forecast-site id whose forecast this stop uses. */
  site: string;
  /** km to that site. */
  dSite: number;
  /** Order inside the site's cluster (1 = best). */
  rank: number;
  access: AccessStatus;
  /** Likely closed at night. */
  closed: boolean;
  reason: string;
  area: string | null;
  /** OpenStreetMap object URL, only when it is an http(s) link. */
  src: string | null;
}

export interface CandidateTileRef {
  file: string;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
}

export interface CandidateIndex {
  version: string;
  licence: string;
  attribution: string[];
  darkness: string | null;
  tiles: CandidateTileRef[];
}

export interface Bounds { west: number; south: number; east: number; north: number }

/** Dots and stop lists appear from this zoom up. */
export const CANDIDATE_MIN_ZOOM = 9;
/** The pipeline keeps stops within 25 km of their site; a little margin for rounding. */
export const STOP_RADIUS_KM = 26;

// Exhaustive over core's AccessStatus: a new status fails the typecheck here.
const KNOWN_ACCESS: Record<AccessStatus, true> = {
  'verified-night-access': true,
  'public-parking-hours-unknown': true,
  'check-park-rules': true,
  'posted-hours-closed-at-night': true,
  'permit-required': true,
  unknown: true,
};
const TILE_FILE = /^-?\d{1,3}_-?\d{1,3}\.json$/; // flat names only, so a bad index can't point elsewhere

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const strOrNull = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

export function parseIndex(raw: unknown): CandidateIndex | null {
  if (!isObj(raw) || typeof raw.version !== 'string' || !Array.isArray(raw.tiles)) return null;
  const tiles = raw.tiles.flatMap((t): CandidateTileRef[] => {
    if (!isObj(t) || typeof t.file !== 'string' || !TILE_FILE.test(t.file)) return [];
    const b: unknown[] = Array.isArray(t.bbox) ? t.bbox : [];
    const [w, s, e, n] = b;
    return b.length === 4 && isNum(w) && isNum(s) && isNum(e) && isNum(n) ? [{ file: t.file, bbox: [w, s, e, n] }] : [];
  });
  return {
    version: raw.version,
    licence: typeof raw.licence === 'string' ? raw.licence : '',
    attribution: Array.isArray(raw.attribution) ? raw.attribution.filter((a): a is string => typeof a === 'string') : [],
    darkness: strOrNull(raw.darkness),
    tiles,
  };
}

/** Malformed entries are dropped. An unrecognised access value becomes "unknown", never anything better. */
export function parseTile(raw: unknown): Candidate[] {
  if (!isObj(raw) || !Array.isArray(raw.candidates)) return [];
  return raw.candidates.flatMap((c): Candidate[] => {
    if (!isObj(c) || typeof c.id !== 'string' || typeof c.site !== 'string' || !isNum(c.lat) || !isNum(c.lon) || !isNum(c.rank)) return [];
    const access = typeof c.access === 'string' && c.access in KNOWN_ACCESS ? (c.access as AccessStatus) : 'unknown';
    return [{
      id: c.id,
      name: strOrNull(c.name),
      kind: typeof c.kind === 'string' ? c.kind : 'place',
      lat: c.lat,
      lon: c.lon,
      site: c.site,
      dSite: isNum(c.dSite) ? c.dSite : NaN,
      rank: c.rank,
      access,
      closed: c.closed !== false, // only an explicit false counts as "not likely closed"
      reason: typeof c.reason === 'string' ? c.reason : '',
      area: strOrNull(c.area),
      src: safeHref(typeof c.src === 'string' ? c.src : null),
    }];
  });
}

/** Tiles of the index whose box overlaps `b`. Touching edges count, so a view on a tile line loads both. */
export function tilesInView(index: CandidateIndex, b: Bounds): string[] {
  return index.tiles
    .filter(({ bbox: [w, s, e, n] }) => w <= b.east && e >= b.west && s <= b.north && n >= b.south)
    .map((t) => t.file);
}

/** A box `km` around a point (good enough at Ontario latitudes; never crosses the antimeridian here). */
export function boxAround(lat: number, lon: number, km: number): Bounds {
  const dLat = km / 111.32;
  const dLon = km / (111.32 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return { west: lon - dLon, south: lat - dLat, east: lon + dLon, north: lat + dLat };
}

/** Never first in a list: likely closed at night, or a permit is needed. */
export const neverFirst = (c: Candidate) => c.closed || c.access === 'posted-hours-closed-at-night' || c.access === 'permit-required';
/** Greyed on the map and in lists: also when access is plainly unknown. */
export const isMuted = (c: Candidate) => neverFirst(c) || c.access === 'unknown';

/** A stop this close to its forecast point is the site itself (the pipeline writes dSite 0 for it). */
const SAME_PLACE_KM = 0.05;

/**
 * The site's other stops in the pipeline's rank order, with closed/permit stops moved behind every other one.
 * The site's own stop is left out (it is the briefing's subject), whatever its rank.
 */
export function stopsForSite(cands: readonly Candidate[], siteId: string): Candidate[] {
  const seen = new Set<string>();
  const out = cands.filter((c) => c.site === siteId && !(c.dSite < SAME_PLACE_KM) && !seen.has(c.id) && seen.add(c.id));
  return out.sort((a, b) => Number(neverFirst(a)) - Number(neverFirst(b)) || a.rank - b.rank || a.id.localeCompare(b.id));
}

const KIND: Record<string, string> = {
  parking: 'parking', slipway: 'boat launch', viewpoint: 'viewpoint', beach: 'beach', picnic_site: 'picnic site', rest_area: 'rest area',
};
export const kindLabel = (kind: string) => KIND[kind] ?? kind.replace(/_/g, ' ');
export const candidateName = (c: Candidate) => c.name ?? `Unnamed ${kindLabel(c.kind)}`;
/** Whole km: the stop and site positions are not precise enough for more. */
export const distanceText = (km: number) => (!Number.isFinite(km) ? 'distance unknown' : km < 0.5 ? 'under 1 km away' : `${Math.round(km)} km away`);
/** The pipeline writes ASCII "(c)"; show the symbol. */
export const attributionText = (s: string) => s.replace(/\(c\)/gi, '©');
