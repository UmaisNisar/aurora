// §10.1 arrival, search space, recommended window, second chance, leave-by.
import type { DarkClass, TimeWindow } from '../types/index.ts';
import { M0 } from '../method/m0.ts';

const MIN = 60_000;

/** A = departure + 1.15 × driveTime + 10 min. */
export const arrivalMs = (departureMs: number, driveMin: number) => departureMs + (M0.driveFactor * driveMin + M0.arrivalBufferMin) * MIN;

/** Leave by = window start − 1.15 × driveTime − 25 min, never earlier than the earliest departure. */
export const leaveByMs = (windowStartMs: number, driveMin: number, departureMs: number) =>
  Math.max(departureMs, windowStartMs - (M0.driveFactor * driveMin + M0.leaveByBufferMin) * MIN);

/** Hours since the previous local noon for an instant in `timeZone` (Intl; DST-aware). */
export function hoursSinceLocalNoon(ms: number, timeZone: string, fmt?: Intl.DateTimeFormat): number {
  const f = fmt ?? new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' });
  let h = 0;
  let m = 0;
  for (const part of f.formatToParts(new Date(ms))) {
    if (part.type === 'hour') h = Number(part.value) % 24;
    else if (part.type === 'minute') m = Number(part.value);
  }
  return (((h - 12) % 24) + 24) % 24 + m / 60;
}

export interface SearchSpace {
  first: number; // first slot index (inclusive)
  darkStart: number; // first dark slot at or after `first` (n when none)
  end: number; // exclusive
  inSearch: boolean[];
  truncatedByData: boolean;
}

/**
 * Slots from A + 15 min (dark adaptation) to the end of the first dark run, the user's latest local
 * hour, or the 72-h forecast horizon, whichever comes first. Nothing before arrival ever counts.
 */
export function searchSpace(opts: {
  slotStartMs: number;
  slotMin: number;
  dark: DarkClass[];
  arrivalMs: number;
  nowMs: number;
  latestLocalHour: number | null;
  /** Hours since local noon at each slot start (needed only when latestLocalHour is set). */
  localNoonHours: (i: number) => number;
}): SearchSpace {
  const n = opts.dark.length;
  const slotMs = opts.slotMin * MIN;
  const startMs = opts.arrivalMs + M0.darkAdaptMin * MIN;
  const horizonMs = opts.nowMs + M0.beyondH * 60 * MIN;
  let first = 0;
  while (first < n && opts.slotStartMs + first * slotMs < startMs) first++;
  let i = first;
  while (i < n && opts.dark[i] === 'not-dark') i++; // skip to the start of darkness
  const darkStart = i;
  while (i < n && opts.dark[i] !== 'not-dark') i++; // to the end of that dark run
  const truncatedByData = i === n;
  let end = i;
  // Never beyond 72 h from now.
  while (end > first && opts.slotStartMs + end * slotMs > horizonMs) end--;
  if (opts.latestLocalHour !== null && end > first) {
    const cutoff = (((opts.latestLocalHour - 12) % 24) + 24) % 24; // hours after local noon
    let j = darkStart; // the slots before darkness cannot count anyway
    let prev = -1;
    while (j < end) {
      const rel = opts.localNoonHours(j);
      // A drop of more than 12 h is a real noon crossing; a DST fall-back only repeats an hour.
      if (rel < prev - 12 || rel + opts.slotMin / 60 > cutoff + 1e-9) break;
      prev = rel;
      j++;
    }
    end = j;
  }
  const inSearch = opts.dark.map((_, k) => k >= first && k < end);
  return { first, darkStart, end, inSearch, truncatedByData };
}

export interface Run {
  start: number;
  end: number; // exclusive
  sum: number;
}

/** Contiguous runs with v_s ≥ 0.5·max v_s; the best run by summed v_s, and a separate second run. */
export function bestRuns(v: Float64Array, inSearch: boolean[]): { best: Run | null; second: Run | null } {
  let max = 0;
  for (let i = 0; i < v.length; i++) if (inSearch[i] && v[i]! > max) max = v[i]!;
  if (max <= 0) return { best: null, second: null };
  const thr = M0.windowRunFraction * max;
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (let i = 0; i < v.length; i++) {
    const ok = inSearch[i] === true && v[i]! >= thr && v[i]! > 0;
    if (ok) {
      if (!cur) cur = { start: i, end: i + 1, sum: 0 };
      cur.end = i + 1;
      cur.sum += v[i]!;
    } else if (cur) { runs.push(cur); cur = null; }
  }
  if (cur) runs.push(cur);
  runs.sort((a, b) => b.sum - a.sum || a.start - b.start);
  return { best: runs[0] ?? null, second: runs[1] ?? null };
}

/** A run on the 30-min grid; a single slot already satisfies the ≥ 30-min minimum. */
export function toWindow(run: Run, slotStartMs: number, slotMin: number): TimeWindow {
  const s = slotStartMs + run.start * slotMin * MIN;
  const e = slotStartMs + run.end * slotMin * MIN;
  return { start: new Date(s).toISOString(), end: new Date(e).toISOString(), minutes: (run.end - run.start) * slotMin };
}
