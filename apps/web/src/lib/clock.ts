import type { TimeWindow } from '@aurora/core';
import { formatDuration } from './format.ts';

/**
 * The app clock. For recorded and replay data it starts at the bundle's referenceNow and only moves
 * when the user fast-forwards it (expedition mode). It never reads the device clock for those modes.
 */
export const FAST_FORWARD_MIN = 30;

export function fastForward(clockMs: number, steps = 1): number {
  return clockMs + steps * FAST_FORWARD_MIN * 60_000;
}

/** Whole minutes from `nowMs` to `iso`, rounded up while in the future so "0 min" never shows early. */
export function minutesUntil(iso: string, nowMs: number): number {
  const d = (Date.parse(iso) - nowMs) / 60_000;
  return d > 0 ? Math.ceil(d) : -Math.floor(-d);
}

export type WindowPhase =
  | { phase: 'none'; text: string }
  | { phase: 'before' | 'open' | 'ended'; minutes: number; text: string };

/** Countdown against the app clock. */
export function windowPhase(window: TimeWindow | null, nowMs: number): WindowPhase {
  if (!window) return { phase: 'none', text: 'No viewing window in this data' };
  const toStart = minutesUntil(window.start, nowMs);
  if (toStart > 0) return { phase: 'before', minutes: toStart, text: `Window opens in ${formatDuration(toStart)}` };
  const toEnd = minutesUntil(window.end, nowMs);
  if (toEnd > 0) return { phase: 'open', minutes: toEnd, text: `Window open now · ends in ${formatDuration(toEnd)}` };
  return { phase: 'ended', minutes: -toEnd, text: toEnd === 0 ? 'Window just ended' : `Window ended ${formatDuration(-toEnd)} ago` };
}

/** Expedition switches to the at-site view once the app clock reaches the estimated arrival. */
export function isAtSite(nowMs: number, arrivalIso: string): boolean {
  const a = Date.parse(arrivalIso);
  return !Number.isNaN(a) && nowMs >= a;
}
