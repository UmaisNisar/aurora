// §12.2 scores for probability forecasts of a binary outcome. Pure: arrays in, numbers out.
// Every function returns null (or a failure result) when the score is undefined, never NaN.

export type Outcome = 0 | 1;

function check(p: readonly number[], o: readonly number[]): void {
  if (p.length !== o.length) throw new RangeError(`forecasts (${p.length}) and outcomes (${o.length}) differ in length`);
  for (let i = 0; i < p.length; i++) {
    if (!(p[i]! >= 0 && p[i]! <= 1)) throw new RangeError(`forecast ${i} is not a probability: ${p[i]}`);
    if (o[i] !== 0 && o[i] !== 1) throw new RangeError(`outcome ${i} is not 0 or 1: ${o[i]}`);
  }
}

const clip = (x: number, eps: number) => Math.min(1 - eps, Math.max(eps, x));

/** Mean squared error of the forecast probability. */
export function brier(p: readonly number[], o: readonly number[]): number | null {
  check(p, o);
  if (p.length === 0) return null;
  let s = 0;
  for (let i = 0; i < p.length; i++) s += (p[i]! - o[i]!) ** 2;
  return s / p.length;
}

/** 1 − BS / BS_ref against a reference forecast (climatology, persistence) given per evaluation. null when BS_ref is 0. */
export function brierSkill(p: readonly number[], o: readonly number[], ref: readonly number[]): number | null {
  const bs = brier(p, o);
  const bsRef = brier(ref, o);
  return bs === null || bsRef === null || bsRef === 0 ? null : 1 - bs / bsRef;
}

/** Mean negative log-likelihood (nats), forecasts clipped to [eps, 1 − eps] so a confident miss costs −ln(eps). */
export function logLoss(p: readonly number[], o: readonly number[], eps = 1e-15): number | null {
  check(p, o);
  if (p.length === 0) return null;
  let s = 0;
  for (let i = 0; i < p.length; i++) { const q = clip(p[i]!, eps); s -= o[i] ? Math.log(q) : Math.log(1 - q); }
  return s / p.length;
}

export interface ReliabilityBin { lo: number; hi: number; n: number; meanForecast: number | null; observedFreq: number | null }

/** Ten fixed bins [0, 0.1), [0.1, 0.2), …, [0.9, 1.0]; the last bin includes 1. */
export function reliabilityBins(p: readonly number[], o: readonly number[]): ReliabilityBin[] {
  check(p, o);
  const n = new Array<number>(10).fill(0), sp = new Array<number>(10).fill(0), so = new Array<number>(10).fill(0);
  for (let i = 0; i < p.length; i++) {
    const b = Math.min(9, Math.floor(p[i]! * 10 + 1e-9)); // 1e-9: a computed 1 − 0.9 = 0.09999999999999998 is bin 1
    n[b]!++; sp[b]! += p[i]!; so[b]! += o[i]!;
  }
  return n.map((k, b) => ({ lo: b / 10, hi: (b + 1) / 10, n: k, meanForecast: k ? sp[b]! / k : null, observedFreq: k ? so[b]! / k : null }));
}

export type FitFailure = 'empty' | 'one-class' | 'no-spread' | 'no-convergence';
export type ReliabilityFit =
  | { ok: true; slope: number; intercept: number; iterations: number }
  | { ok: false; reason: FitFailure; detail: string };

/** Forecasts are clipped to [LOGIT_EPS, 1 − LOGIT_EPS] before logit(p), so a forecast of 0 or 1 is a finite covariate (±6.9). */
export const LOGIT_EPS = 1e-3;

/**
 * Reliability slope and intercept: the maximum-likelihood logistic regression logit P(o = 1) = a + b·logit(p),
 * by Newton–Raphson (IRLS) with step halving. A calibrated forecast has b = 1, a = 0. Fails, with the reason,
 * when the sample is empty or one class, when every forecast is equal, or when the fit does not converge
 * (perfect separation drives the coefficients to infinity).
 */
export function reliabilityFit(p: readonly number[], o: readonly number[], opts: { eps?: number; maxIter?: number; tol?: number } = {}): ReliabilityFit {
  check(p, o);
  const { eps = LOGIT_EPS, maxIter = 100, tol = 1e-10 } = opts;
  if (p.length === 0) return { ok: false, reason: 'empty', detail: 'no evaluations' };
  const pos = o.reduce<number>((s, y) => s + y, 0);
  if (pos === 0 || pos === o.length) return { ok: false, reason: 'one-class', detail: `every outcome is ${pos ? 1 : 0}` };
  const x = p.map((v) => { const q = clip(v, eps); return Math.log(q / (1 - q)); });
  if (x.every((v) => v === x[0])) return { ok: false, reason: 'no-spread', detail: 'every forecast is the same' };
  const ll = (a: number, b: number) => {
    let s = 0;
    for (let i = 0; i < x.length; i++) { const z = a + b * x[i]!; s += o[i]! * z - (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))); }
    return s;
  };
  let a = 0, b = 0, cur = ll(a, b);
  for (let it = 1; it <= maxIter; it++) {
    let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
    for (let i = 0; i < x.length; i++) {
      const pi = 1 / (1 + Math.exp(-(a + b * x[i]!)));
      const w = pi * (1 - pi), r = o[i]! - pi, xi = x[i]!;
      g0 += r; g1 += r * xi; h00 += w; h01 += w * xi; h11 += w * xi * xi;
    }
    const det = h00 * h11 - h01 * h01;
    if (!(det > 1e-12 * Math.max(1, h00 * h11))) return { ok: false, reason: 'no-convergence', detail: `information matrix became singular after ${it - 1} iterations (separation?)` };
    let da = (h11 * g0 - h01 * g1) / det, db = (h00 * g1 - h01 * g0) / det;
    let next = ll(a + da, b + db);
    for (let k = 0; k < 30 && next < cur; k++) { da /= 2; db /= 2; next = ll(a + da, b + db); }
    a += da; b += db; cur = next;
    if (Math.max(Math.abs(da), Math.abs(db)) < tol) return { ok: true, slope: b, intercept: a, iterations: it };
  }
  return { ok: false, reason: 'no-convergence', detail: `no convergence in ${maxIter} iterations (separation?)` };
}

/** ROC AUC as the Mann–Whitney probability that a random event outranks a random non-event; ties count one half. */
export function rocAuc(p: readonly number[], o: readonly number[]): number | null {
  check(p, o);
  const idx = p.map((_, i) => i).sort((i, j) => p[i]! - p[j]!);
  let rankSumPos = 0, nPos = 0;
  for (let s = 0; s < idx.length;) {
    let e = s;
    while (e + 1 < idx.length && p[idx[e + 1]!] === p[idx[s]!]) e++;
    const midRank = (s + e) / 2 + 1; // average 1-based rank of the tied run
    for (let k = s; k <= e; k++) if (o[idx[k]!]) { rankSumPos += midRank; nPos++; }
    s = e + 1;
  }
  const nNeg = p.length - nPos;
  if (nPos === 0 || nNeg === 0) return null;
  return (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}
