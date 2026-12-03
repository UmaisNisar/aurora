// §12.3 uncertainty: a block bootstrap by night. Evaluations on one night share one storm (and often one
// cloud system), so whole nights are resampled with replacement, never single evaluations.

/** mulberry32: a small seeded PRNG, so the same input and seed always give the same intervals. */
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Linear-interpolation quantile (type 7) of an ascending array. */
export function quantile(sorted: readonly number[], q: number): number {
  const h = (sorted.length - 1) * q;
  const lo = Math.floor(h);
  return sorted[lo]! + (h - lo) * ((sorted[Math.min(lo + 1, sorted.length - 1)]! - sorted[lo]!));
}

/**
 * A percentile interval. `failed` counts resamples whose statistic was undefined (null or not finite), for
 * example a resample with one outcome class; lo/hi are taken over the others and are null when none succeeded.
 */
export interface Interval { lo: number | null; hi: number | null; failed: number; resamples: number }

export interface BootstrapOptions { resamples?: number; seed?: number; level?: number }
export const BOOTSTRAP_DEFAULTS = { resamples: 1000, seed: 20261203, level: 0.95 } as const;

export type Statistic<T> = (xs: readonly T[]) => number | null;

/** Percentile intervals for several statistics from the same night resamples. */
export function bootstrapByNight<T, K extends string>(
  items: readonly T[], nightOf: (t: T) => string, stats: Record<K, Statistic<T>>, opts: BootstrapOptions = {},
): Record<K, Interval> {
  const { resamples, seed, level } = { ...BOOTSTRAP_DEFAULTS, ...opts };
  const byNight = new Map<string, T[]>();
  for (const t of items) { const k = nightOf(t); const g = byNight.get(k); if (g) g.push(t); else byNight.set(k, [t]); }
  const nights = [...byNight.keys()].sort().map((k) => byNight.get(k)!); // sorted: independent of input order
  const keys = Object.keys(stats) as K[];
  const values = new Map<K, number[]>(keys.map((k) => [k, []]));
  const rnd = mulberry32(seed);
  for (let r = 0; r < resamples && nights.length > 0; r++) {
    const xs: T[] = [];
    for (let k = 0; k < nights.length; k++) xs.push(...nights[Math.floor(rnd() * nights.length)]!);
    for (const k of keys) { const v = stats[k](xs); if (v !== null && Number.isFinite(v)) values.get(k)!.push(v); }
  }
  const out = {} as Record<K, Interval>;
  for (const k of keys) {
    const v = values.get(k)!.sort((a, b) => a - b);
    const ran = nights.length > 0 ? resamples : 0;
    out[k] = v.length
      ? { lo: quantile(v, (1 - level) / 2), hi: quantile(v, 1 - (1 - level) / 2), failed: ran - v.length, resamples: ran }
      : { lo: null, hi: null, failed: ran, resamples: ran };
  }
  return out;
}
