// Matching forecast-log records (scripts/log/record.ts, schema 1 or 2) with truth into component outcome pairs (§12.2).
//
// Darkness is not a field of the record. It is read from `kpReq`: the engine sets kpReq only for slots that are
// not 'not-dark' (evaluate.ts kpReqArr), and its penalties are finite, so in a record without the flag
// 'not-reachable-by-model' a slot is dark exactly when kpReq is not null. With that flag kpReq is null in every
// slot: the activity outcome is still defined (an infinite requirement is never reached), the sky outcome is not,
// and such records are counted as `darknessUnknown` and left out of the sky stream. Astronomy is never recomputed.
import { M0 } from '@aurora/core';
import type { Outcome } from './scores.ts';

const HOUR = 3_600_000;

/** The record fields matching reads. Anything else in the line is ignored. */
export interface LogRecordInput {
  schema: 1 | 2;
  loggedAt: string;
  siteId: string;
  siteSetVersion?: string;
  windowStart: string;
  windowEnd: string;
  leadTargetH: number;
  state: string;
  flags: string[];
  components: { activityReachShare: number | null; skyClearShare: number | null } | null;
  slots: { time: string; kpReq: number | null }[];
}

/** Observed 3-hourly Kp for the UTC block starting at blockStart (00, 03, …, 21 UTC). */
export interface KpTruth { blockStart: string; kp: number; provisional: boolean }
/** Total cloud (percent) for the UTC hour starting at `time` at a forecast site. A 30-min slot uses the hour it starts in. */
export interface CloudTruth { siteId: string; time: string; totalCloudPct: number; provisional: boolean }

export type Component = 'activity' | 'sky';
export type LeadBin = '0-6h' | '6-24h' | '24-72h';
/** §12.3 lead bins, upper bound inclusive like M0's byLead: 6 h is in 0–6 h, 24 h in 6–24 h. */
export const LEAD_BINS: readonly { id: LeadBin; maxH: number }[] = [{ id: '0-6h', maxH: 6 }, { id: '6-24h', maxH: 24 }, { id: '24-72h', maxH: 72 }];
export const leadBinOf = (h: number): LeadBin | null => (h >= 0 ? (LEAD_BINS.find((b) => h <= b.maxH)?.id ?? null) : null);

export interface MatchedPair {
  component: Component;
  siteId: string;
  windowStart: string;
  leadTargetH: number;
  leadBin: LeadBin;
  night: string;
  p: number;
  o: Outcome;
  /** At least one truth value used was provisional: scored in a separate stream, never fed to the switch. */
  provisional: boolean;
}

export interface ComponentCounts { scored: number; provisional: number; immature: number }
export interface MatchCounts {
  lines: number;
  /** `{ schema, loggedAt, error }` lines: the bundle could not be built. */
  errorLines: number;
  malformed: number;
  duplicates: number;
  cantTell: number;
  nullComponents: number;
  outsideLeadBins: number;
  badTruth: number;
  activity: ComponentCounts;
  sky: ComponentCounts & { darknessUnknown: number };
}

/**
 * The night an evaluation belongs to: the local calendar date of windowStart − 12 h in `timeZone`. W1 (21:00–00:00)
 * and W2 (00:00–03:00) of one evening share it, and so do all sites: one night is one storm.
 */
export function nightKey(windowStart: string, timeZone = 'America/Toronto'): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(Date.parse(windowStart) - 12 * HOUR));
  const get = (t: string) => parts.find((x) => x.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const isIso = (x: unknown): x is string => typeof x === 'string' && Number.isFinite(Date.parse(x));
const isShare = (x: unknown) => x === null || (typeof x === 'number' && x >= 0 && x <= 1);

function isRecord(x: unknown): x is LogRecordInput {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  const c = r.components as Record<string, unknown> | null | undefined;
  return (r.schema === 1 || r.schema === 2) && isIso(r.loggedAt) && typeof r.siteId === 'string' && isIso(r.windowStart) && isIso(r.windowEnd)
    && typeof r.leadTargetH === 'number' && typeof r.state === 'string' && Array.isArray(r.flags)
    && (c === null || (typeof c === 'object' && c !== undefined && isShare(c.activityReachShare) && isShare(c.skyClearShare)))
    && Array.isArray(r.slots) && r.slots.every((s: unknown) => {
      const t = s as Record<string, unknown> | null;
      return t !== null && typeof t === 'object' && isIso(t.time) && (t.kpReq === null || typeof t.kpReq === 'number');
    });
}

interface Truth { value: number; provisional: boolean }
/** Index truth by key. A definitive value replaces a provisional one; otherwise the first value is kept. */
function index<T>(rows: readonly T[], key: (t: T) => string | null, value: (t: T) => number, ok: (v: number) => boolean, prov: (t: T) => boolean, bad: { n: number }) {
  const m = new Map<string, Truth>();
  for (const t of rows) {
    const k = key(t);
    const v = value(t);
    if (k === null || !Number.isFinite(v) || !ok(v)) { bad.n++; continue; }
    const prev = m.get(k);
    if (!prev || (prev.provisional && !prov(t))) m.set(k, { value: v, provisional: prov(t) === true });
  }
  return m;
}
const floorTo = (iso: string, step: number) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? String(Math.floor(ms / step) * step) : null; };

export function matchRecords(lines: readonly unknown[], truth: { kp: readonly KpTruth[]; cloud: readonly CloudTruth[] }, opts: { timeZone?: string } = {}): { pairs: MatchedPair[]; counts: MatchCounts } {
  const counts: MatchCounts = {
    lines: lines.length, errorLines: 0, malformed: 0, duplicates: 0, cantTell: 0, nullComponents: 0, outsideLeadBins: 0, badTruth: 0,
    activity: { scored: 0, provisional: 0, immature: 0 }, sky: { scored: 0, provisional: 0, immature: 0, darknessUnknown: 0 },
  };
  const bad = { n: 0 };
  const kp = index(truth.kp, (t) => (isIso(t.blockStart) ? floorTo(t.blockStart, 3 * HOUR) : null), (t) => t.kp, (v) => v >= 0 && v <= 9, (t) => t.provisional, bad);
  const cloud = index(truth.cloud, (t) => (isIso(t.time) && typeof t.siteId === 'string' ? `${t.siteId}|${floorTo(t.time, HOUR)}` : null), (t) => t.totalCloudPct, (v) => v >= 0 && v <= 100, (t) => t.provisional, bad);
  counts.badTruth = bad.n;

  // Dedupe on (siteId, windowStart, leadTargetH), keeping the earliest loggedAt (the run made at the nominal lead).
  const kept = new Map<string, LogRecordInput>();
  for (const line of lines) {
    if (typeof line === 'object' && line !== null && 'error' in line) { counts.errorLines++; continue; }
    if (!isRecord(line)) { counts.malformed++; continue; }
    const key = `${line.siteId}|${Date.parse(line.windowStart)}|${line.leadTargetH}`;
    const prev = kept.get(key);
    if (prev) counts.duplicates++;
    if (!prev || Date.parse(line.loggedAt) < Date.parse(prev.loggedAt)) kept.set(key, line);
  }

  const pairs: MatchedPair[] = [];
  for (const r of kept.values()) {
    if (r.state === 'cant-tell') { counts.cantTell++; continue; }
    const c = r.components;
    if (!c || c.activityReachShare === null || c.skyClearShare === null || r.slots.length === 0) { counts.nullComponents++; continue; }
    const leadBin = leadBinOf(r.leadTargetH);
    if (!leadBin) { counts.outsideLeadBins++; continue; }
    const base = { siteId: r.siteId, windowStart: r.windowStart, leadTargetH: r.leadTargetH, leadBin, night: nightKey(r.windowStart, opts.timeZone) };
    const push = (component: Component, p: number, o: boolean, prov: boolean) => {
      pairs.push({ ...base, component, p, o: o ? 1 : 0, provisional: prov });
      counts[component][prov ? 'provisional' : 'scored']++;
    };

    // Activity: observed Kp of the slot's 3-h block ≥ the slot's kpReq, in any slot where kpReq is set (dark).
    const kps = r.slots.map((s) => kp.get(floorTo(s.time, 3 * HOUR)!));
    if (kps.some((t) => !t)) counts.activity.immature++;
    else push('activity', c.activityReachShare, r.slots.some((s, i) => s.kpReq !== null && kps[i]!.value >= s.kpReq), kps.some((t) => t!.provisional));

    // Sky: truth total cloud at or below the engine's clear threshold (ceff ≤ M0.clearCeffMax) in any dark slot.
    if (r.flags.includes('not-reachable-by-model')) { counts.sky.darknessUnknown++; continue; }
    const clouds = r.slots.map((s) => cloud.get(`${r.siteId}|${floorTo(s.time, HOUR)}`));
    if (clouds.some((t) => !t)) counts.sky.immature++;
    else push('sky', c.skyClearShare, r.slots.some((s, i) => s.kpReq !== null && clouds[i]!.value <= M0.clearCeffMax), clouds.some((t) => t!.provisional));
  }
  return { pairs, counts };
}
