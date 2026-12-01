// Time grids and alignment shared by capture and build. Pure functions; tested in scripts/lib/grid.test.ts.

export const HOUR = 3_600_000;
export const SLOT_MS = 30 * 60_000;
export const BLOCK_MS = 3 * HOUR;
export const DAY = 24 * HOUR;

export const isoZ = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const floorTo = (ms: number, step: number) => Math.floor(ms / step) * step;

export interface Grid {
  slotStart: number;
  slots: number;
  blockStart: number;
  blocks: number;
}

/** 30-min slots from referenceNow (floored to :00/:30) and 3-h Kp blocks covering every slot. */
export function makeGrid(referenceNow: string, slots = 72): Grid {
  const slotStart = floorTo(Date.parse(referenceNow), SLOT_MS);
  const blockStart = floorTo(slotStart, BLOCK_MS);
  const blocks = Math.ceil((slotStart + slots * SLOT_MS - blockStart) / BLOCK_MS);
  return { slotStart, slots, blockStart, blocks };
}

// Parsing every timestamp of a 3-year climatology series on each of ~900 calls was 85% of a build.
// The hour → index map is built once per `times` array (rebuilt if its length changes).
const hourIndexCache = new WeakMap<readonly string[], { length: number; index: Map<number, number> }>();
function hourIndex(times: readonly string[]): Map<number, number> {
  const hit = hourIndexCache.get(times);
  if (hit && hit.length === times.length) return hit.index;
  const index = new Map<number, number>();
  times.forEach((t, i) => index.set(Date.parse(t), i)); // a repeated hour keeps its last value, as before
  hourIndexCache.set(times, { length: times.length, index });
  return index;
}

/** Hourly series → 30-min slots (each hour fills both of its slots). Missing hours stay null. */
export function hourlyToSlots(times: readonly string[], values: readonly (number | null)[], slotStart: number, slots: number, shiftMs = 0): (number | null)[] {
  const index = hourIndex(times);
  return Array.from({ length: slots }, (_, i) => {
    const k = index.get(floorTo(slotStart + i * SLOT_MS + shiftMs, HOUR));
    return k === undefined ? null : (values[k] ?? null);
  });
}

/** Point values (block start time → Kp) → kp3h array from blockStart. Missing blocks stay null. */
export function toBlocks(byTime: Map<number, number>, blockStart: number, blocks: number, shiftMs = 0): (number | null)[] {
  return Array.from({ length: blocks }, (_, i) => byTime.get(blockStart + i * BLOCK_MS + shiftMs) ?? null);
}

/** Init time ("YYYY-MM-DDTHH:MM") of the latest run on a `cycleH` cycle whose init + lagH ≤ referenceNow. */
export function latestRunBefore(referenceNow: string, lagH: number, cycleH = 12): string {
  const latest = floorTo(Date.parse(referenceNow) - lagH * HOUR, cycleH * HOUR);
  return isoZ(latest).slice(0, 16);
}

/**
 * Previous-runs offset for each slot: the smallest N ≥ 1 with validTime − N·24 h + lagH ≤ referenceNow,
 * so every value used comes from a run made before referenceNow (null if N would exceed maxN).
 */
export function previousDayOffsets(referenceNow: string, slotStart: number, slots: number, lagH: number, maxN: number): (number | null)[] {
  const ref = Date.parse(referenceNow);
  return Array.from({ length: slots }, (_, i) => {
    const valid = floorTo(slotStart + i * SLOT_MS, HOUR);
    const n = Math.max(1, Math.ceil((valid + lagH * HOUR - ref) / DAY));
    return n <= maxN ? n : null;
  });
}

/**
 * GFZ files updated between 3-hour runs carry "interpolated, shifted" 3-h values that start off the
 * 00/03/…/21 grid. Each value covers [t, t+3h); assign it to the grid block it overlaps most
 * (offset 1 h → the block it starts in, offset 2 h → the next one). Returns the offset so the caller
 * can disclose it; on-grid rows pass through unchanged.
 */
export function alignToBlocks(points: { time: string; value: number | null }[]): { byTime: Map<number, number>; offsetH: number } {
  const byTime = new Map<number, number>();
  let offsetH = 0;
  for (const p of points) {
    const t = Date.parse(p.time);
    const off = t - floorTo(t, BLOCK_MS);
    if (off % HOUR !== 0) throw new Error(`GFZ row ${p.time} is not on a whole hour`);
    offsetH = off / HOUR;
    const block = off <= HOUR ? floorTo(t, BLOCK_MS) : floorTo(t, BLOCK_MS) + BLOCK_MS;
    if (p.value !== null && !byTime.has(block)) byTime.set(block, p.value);
  }
  return { byTime, offsetH };
}

/** Deterministic PRNG (mulberry32) seeded from a string, so sampled climatology is reproducible. */
export function seededRandom(seed: string): () => number {
  let h = 1779033703;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t + 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The same instant moved to another year and shifted by whole days (same UTC time of day).
 * Returns the shift in ms, so a series can be read with `shiftMs`.
 */
export function analogShiftMs(refMs: number, year: number, dayOffset: number): number {
  const d = new Date(refMs);
  const moved = Date.UTC(year, d.getUTCMonth(), d.getUTCDate() + dayOffset, d.getUTCHours(), d.getUTCMinutes());
  return moved - refMs;
}

export interface Analog {
  year: number;
  dayOffset: number;
  shiftMs: number;
}

/**
 * Sample `n` analog nights from `years` within ±`window` days, without replacement. Candidates are
 * kept only if `complete(shiftMs)` (all needed values exist) and the shifted window does not overlap
 * any `excludeMs` range (e.g. the replay night itself).
 */
export function sampleAnalogs(opts: {
  refMs: number;
  years: number[];
  window: number;
  n: number;
  seed: string;
  spanMs: number;
  complete: (shiftMs: number) => boolean;
  excludeMs?: [number, number][];
}): Analog[] {
  const candidates: Analog[] = [];
  for (const year of opts.years) {
    for (let dayOffset = -opts.window; dayOffset <= opts.window; dayOffset++) {
      const shiftMs = analogShiftMs(opts.refMs, year, dayOffset);
      const start = opts.refMs + shiftMs;
      const overlaps = (opts.excludeMs ?? []).some(([a, b]) => start < b && start + opts.spanMs > a);
      if (!overlaps && opts.complete(shiftMs)) candidates.push({ year, dayOffset, shiftMs });
    }
  }
  const rand = seededRandom(opts.seed);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
  }
  return candidates.slice(0, opts.n).sort((a, b) => a.shiftMs - b.shiftMs);
}
