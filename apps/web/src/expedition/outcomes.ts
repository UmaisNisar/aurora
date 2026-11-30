import type { BundleMode } from '@aurora/core';
import { readJson, writeJson, type KeyValueStore } from '../lib/storage.ts';

/**
 * Outcome reports ("Did you see it?"). Phase 1: stored on this device only, never sent.
 * PRODUCT_SPEC section 9: the destination id and the time, never a track or the user's location.
 */
export const OUTCOMES = [
  { id: 'naked-eye', label: 'Saw it naked-eye' },
  { id: 'camera-only', label: 'Camera only' },
  { id: 'nothing', label: 'Nothing' },
  { id: 'clouded-out', label: 'Clouded out' },
] as const;
export type Outcome = (typeof OUTCOMES)[number]['id'];

export interface OutcomeReport {
  siteId: string;
  bundleId: string;
  mode: BundleMode;
  outcome: Outcome;
  /** App-clock time of the report (replay/recorded time for those modes). */
  at: string;
}

const KEY = 'aurora.outcomes.v1';
const MAX = 200;
const MODES: readonly BundleMode[] = ['live', 'recorded', 'replay'];
const isOutcome = (v: unknown): v is Outcome => OUTCOMES.some((o) => o.id === v);

function parseReports(raw: unknown): OutcomeReport[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r): OutcomeReport[] => {
    if (typeof r !== 'object' || r === null) return [];
    const o = r as Record<string, unknown>;
    const ok =
      typeof o.siteId === 'string' && typeof o.bundleId === 'string' && MODES.includes(o.mode as BundleMode) &&
      isOutcome(o.outcome) && typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at));
    return ok ? [{ siteId: o.siteId as string, bundleId: o.bundleId as string, mode: o.mode as BundleMode, outcome: o.outcome as Outcome, at: o.at as string }] : [];
  });
}

export function loadOutcomes(store?: KeyValueStore | null): OutcomeReport[] {
  return readJson(KEY, parseReports, [], store);
}

/** Appends a report (keeping the newest MAX). Returns false when storage is unavailable. */
export function saveOutcome(report: OutcomeReport, store?: KeyValueStore | null): boolean {
  const next = [...loadOutcomes(store), report].slice(-MAX);
  return writeJson(KEY, next, store);
}
