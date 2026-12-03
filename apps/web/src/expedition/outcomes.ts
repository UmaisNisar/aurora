import type { BundleMode, RecState } from '@aurora/core';
import { readJson, writeJson, type KeyValueStore } from '../lib/storage.ts';

/**
 * Outcome reports, FORECASTING_METHODOLOGY §12.1: eye yes/no, camera yes/no/not tried, sky clear/partly/clouded,
 * asked at the site and again on the next open after an expedition. Stored on this device; uploaded only when the
 * user turns on "Share my reports" (alerts/settings.ts), and then only the site id, the night and the answers.
 * PRODUCT_SPEC section 9: never a track or the user's location.
 */
export const EYE = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] as const;
export const CAMERA = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }, { id: 'not-tried', label: "Didn't try" }] as const;
export const SKY = [{ id: 'clear', label: 'Clear' }, { id: 'partly', label: 'Partly cloudy' }, { id: 'clouded', label: 'Clouded out' }] as const;
export type Eye = (typeof EYE)[number]['id'];
export type Camera = (typeof CAMERA)[number]['id'];
export type Sky = (typeof SKY)[number]['id'];
export interface Answers { eye: Eye; camera: Camera; sky: Sky }

export interface OutcomeReport {
  /** `${tripId}|${asked}`, so answering again at the same point replaces the earlier answer. */
  id: string;
  tripId: string | null;
  siteId: string;
  bundleId: string;
  mode: BundleMode;
  /** App-clock time of the report (replay/recorded time for those modes). */
  at: string;
  /** The local date the night began on (YYYY-MM-DD). */
  night: string;
  /** null only on reports migrated from the Phase 1 format, which did not ask this. */
  eye: Eye | null;
  camera: Camera | null;
  sky: Sky | null;
  asked: 'site' | 'next-open' | 'legacy';
  methodVersion: string | null;
  stateShown: RecState | null;
  pShown: number | null;
  uploaded: boolean;
  /** The server refused it (HTTP 400): kept on the device, never sent again. */
  rejected?: boolean;
  /** The Phase 1 answer a migrated report came from. */
  legacyOutcome?: LegacyOutcome;
}

const KEY = 'aurora.outcomes.v2';
const V1_KEY = 'aurora.outcomes.v1';
const MAX = 200;
const MODES: readonly BundleMode[] = ['live', 'recorded', 'replay'];
const oneOf = <T extends string>(list: readonly { id: T }[], v: unknown): v is T => list.some((o) => o.id === v);
const nullOr = <T>(ok: (v: unknown) => v is T, v: unknown): T | null | undefined => (v === null ? null : ok(v) ? v : undefined);
const str = (v: unknown): v is string => typeof v === 'string';

const nightFmt = new Map<string, Intl.DateTimeFormat>();
/** The local date at (t − 12 h): a report at 2 AM belongs to the night that began the evening before. */
export function nightOf(iso: string, timeZone: string): string {
  let f = nightFmt.get(timeZone);
  if (!f) nightFmt.set(timeZone, (f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })));
  return f.format(new Date(Date.parse(iso) - 12 * 3_600_000));
}

function parseReport(r: unknown): OutcomeReport | null {
  if (typeof r !== 'object' || r === null) return null;
  const o = r as Record<string, unknown>;
  const eye = nullOr((v): v is Eye => oneOf(EYE, v), o.eye);
  const camera = nullOr((v): v is Camera => oneOf(CAMERA, v), o.camera);
  const sky = nullOr((v): v is Sky => oneOf(SKY, v), o.sky);
  const ok = str(o.id) && (o.tripId === null || str(o.tripId)) && str(o.siteId) && str(o.bundleId) && MODES.includes(o.mode as BundleMode) &&
    str(o.at) && !Number.isNaN(Date.parse(o.at)) && str(o.night) && eye !== undefined && camera !== undefined && sky !== undefined &&
    (o.asked === 'site' || o.asked === 'next-open' || o.asked === 'legacy') && (o.methodVersion === null || str(o.methodVersion)) &&
    (o.stateShown === null || str(o.stateShown)) && (o.pShown === null || typeof o.pShown === 'number') && typeof o.uploaded === 'boolean' && (o.rejected === undefined || typeof o.rejected === 'boolean');
  if (!ok) return null;
  return { ...(o as unknown as OutcomeReport), eye, camera, sky };
}

// ─── Phase 1 format (aurora.outcomes.v1): one answer from four choices. Migrated once, never deleted. ───
const LEGACY = { 'naked-eye': { eye: 'yes', camera: null, sky: null }, 'camera-only': { eye: 'no', camera: 'yes', sky: null }, nothing: { eye: 'no', camera: null, sky: null }, 'clouded-out': { eye: 'no', camera: null, sky: 'clouded' } } as const;
type LegacyOutcome = keyof typeof LEGACY;

export function migrateV1(raw: unknown, timeZone: string): OutcomeReport[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r, i): OutcomeReport[] => {
    const o = (typeof r === 'object' && r !== null ? r : {}) as Record<string, unknown>;
    if (!str(o.siteId) || !str(o.bundleId) || !MODES.includes(o.mode as BundleMode) || !str(o.at) || Number.isNaN(Date.parse(o.at)) || !(typeof o.outcome === 'string' && o.outcome in LEGACY)) return [];
    const legacyOutcome = o.outcome as LegacyOutcome;
    return [{
      id: `legacy-${i}`, tripId: null, siteId: o.siteId, bundleId: o.bundleId, mode: o.mode as BundleMode, at: o.at, night: nightOf(o.at, timeZone),
      ...LEGACY[legacyOutcome], asked: 'legacy', methodVersion: null, stateShown: null, pShown: null, uploaded: false, legacyOutcome,
    }];
  });
}

export function loadOutcomes(store?: KeyValueStore | null, timeZone = 'America/Toronto'): OutcomeReport[] {
  const parse = (raw: unknown) => (Array.isArray(raw) ? raw.map(parseReport).filter((r): r is OutcomeReport => r !== null) : []);
  const current = readJson<OutcomeReport[] | null>(KEY, parse, null, store);
  if (current !== null) return current;
  const migrated = readJson(V1_KEY, (raw) => migrateV1(raw, timeZone), [], store);
  if (migrated.length) writeJson(KEY, migrated, store); // the v1 key is left in place as a backup
  return migrated;
}

/** Adds a report, replacing one with the same id (newest MAX kept). Returns false when storage is unavailable. */
export function saveOutcome(report: OutcomeReport, store?: KeyValueStore | null): boolean {
  const next = [...loadOutcomes(store).filter((r) => r.id !== report.id), report].slice(-MAX);
  return writeJson(KEY, next, store);
}

/** A saved report's answers, as a starting point for asking again. */
export const answersOf = (r: OutcomeReport | undefined): Partial<Answers> | undefined =>
  r && { eye: r.eye ?? undefined, camera: r.camera ?? undefined, sky: r.sky ?? undefined };

export function markUploaded(ids: readonly string[], store?: KeyValueStore | null): void {
  writeJson(KEY, loadOutcomes(store).map((r) => (ids.includes(r.id) ? { ...r, uploaded: true } : r)), store);
}

export function markRejected(ids: readonly string[], store?: KeyValueStore | null): void {
  writeJson(KEY, loadOutcomes(store).map((r) => (ids.includes(r.id) ? { ...r, rejected: true } : r)), store);
}

/** One upload per live expedition (the server has no update): the earliest complete report of a trip not yet sent. */
export function toUpload(reports: readonly OutcomeReport[]): OutcomeReport[] {
  const sentTrips = new Set(reports.filter((r) => r.uploaded).map((r) => r.tripId));
  const out: OutcomeReport[] = [];
  for (const r of reports) {
    if (r.mode !== 'live' || r.rejected || r.asked === 'legacy' || r.tripId === null || sentTrips.has(r.tripId) || !r.eye || !r.camera || !r.sky || !r.methodVersion) continue;
    sentTrips.add(r.tripId);
    out.push(r);
  }
  return out;
}

// ─── The "next open" ask: set when a live expedition starts, shown on a later app open once arrival has passed. ───
export interface PendingAsk {
  tripId: string;
  siteId: string;
  siteName: string;
  bundleId: string;
  night: string;
  arrivalAt: string;
  methodVersion: string;
  stateShown: RecState;
  pShown: number | null;
}
const PENDING = 'aurora.trip.pending.v1';
export function loadPending(store?: KeyValueStore | null): PendingAsk | null {
  return readJson<PendingAsk | null>(PENDING, (raw) => {
    const o = raw as Record<string, unknown> | null;
    return o && str(o.tripId) && str(o.siteId) && str(o.siteName) && str(o.bundleId) && str(o.night) && str(o.arrivalAt) && str(o.methodVersion) && str(o.stateShown) ? (o as unknown as PendingAsk) : null;
  }, null, store);
}
export const savePending = (p: PendingAsk | null, store?: KeyValueStore | null) => writeJson(PENDING, p, store);
