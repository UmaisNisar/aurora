// §8.2 pair-v0 and §8.3 range-v0. Slots are bits in Uint32Array masks (32 slots per word).
// hit_ij = any(A_i & S_j). Slot visibility and EVM are separable (v_s = PA(s)·PS(s)) because activity
// and sky are paired independently, so only `hit` needs the pair loop. No 1 − Π(1 − p) anywhere.
import { M0 } from '../method/m0.ts';

export interface Weighted {
  mask: Uint32Array;
  w: number;
}

export const words = (n: number) => Math.ceil(n / 32);
export const hasBit = (m: Uint32Array, i: number) => (m[i >>> 5]! & (1 << (i & 31))) !== 0;
export function setBit(m: Uint32Array, i: number): void {
  m[i >>> 5] = m[i >>> 5]! | (1 << (i & 31));
}

/** Merges identical masks (many members give the same slots) and drops empty ones from the pair loop. */
export function dedupe(masks: Uint32Array[], weights: number[]): Weighted[] {
  const byKey = new Map<string, Weighted>();
  masks.forEach((mask, k) => {
    const key = mask.join(',');
    const e = byKey.get(key);
    if (e) e.w += weights[k]!;
    else byKey.set(key, { mask, w: weights[k]! });
  });
  return [...byKey.values()];
}

/** Within-group weighted hit rate for every (activity group, sky group). */
export function hitMatrix(act: Weighted[][], sky: Weighted[][]): number[][] {
  return act.map((ag) =>
    sky.map((sg) => {
      let h = 0;
      for (const a of ag) {
        if (a.mask.every((x) => x === 0)) continue;
        let hw = 0;
        for (const s of sg) {
          for (let k = 0; k < a.mask.length; k++) {
            if ((a.mask[k]! & s.mask[k]!) !== 0) { hw += s.w; break; }
          }
        }
        h += a.w * hw;
      }
      return h;
    }),
  );
}

export function slotShare(group: Weighted[], n: number): Float64Array {
  const out = new Float64Array(n);
  for (const g of group) for (let i = 0; i < n; i++) if (hasBit(g.mask, i)) out[i] = out[i]! + g.w;
  return out;
}

export interface Pairing {
  H: number[][]; // [activity group][sky group]; group 0 = forecast, 1 = climatology
  pa: Float64Array[]; // per activity group: weighted share of members visible-capable per slot
  ps: Float64Array[]; // per sky group: weighted share of clear members per slot
}

export function pair(act: Weighted[][], sky: Weighted[][], n: number): Pairing {
  return { H: hitMatrix(act, sky), pa: act.map((g) => slotShare(g, n)), ps: sky.map((g) => slotShare(g, n)) };
}

export interface Combined {
  p: number;
  v: Float64Array; // slot visibility
  evm: number; // expected visible minutes
}

/** Applies the group weights: wa = [forecast, climatology] activity weights, ws likewise for sky. */
export function combine(pr: Pairing, wa: readonly number[], ws: readonly number[], presence: number, slotMin: number): Combined {
  let p = 0;
  for (let a = 0; a < wa.length; a++) for (let s = 0; s < ws.length; s++) p += wa[a]! * ws[s]! * (pr.H[a]?.[s] ?? 0);
  const n = pr.pa[0]?.length ?? 0;
  const v = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let A = 0;
    let S = 0;
    for (let a = 0; a < wa.length; a++) A += wa[a]! * (pr.pa[a]?.[i] ?? 0);
    for (let s = 0; s < ws.length; s++) S += ws[s]! * (pr.ps[s]?.[i] ?? 0);
    v[i] = A * S;
    sum += A * S;
  }
  return { p: Math.min(1, Math.max(0, p)), v, evm: sum * slotMin * presence };
}

export interface RangeInput {
  p: number;
  /** One pairing per prior corner (δ × clear threshold [× light pollution]). */
  corners: Pairing[];
  lambdaAct: number;
  lambdaSky: number;
  hasClimAct: boolean;
  hasClimSky: boolean;
  nEff: number; // forecast activity members
  slotMin: number;
}

export interface Range {
  pLow: number;
  pHigh: number;
  evmLow: number;
  evmHigh: number;
}

/** §8.3 sensitivity range: recompute p at the prior corners, then widen by a sampling margin. */
export function sensitivityRange(r: RangeInput): Range {
  const actW: number[][] = r.hasClimAct
    ? M0.lambdaCornerFactors.map((f) => { const l = Math.min(1, r.lambdaAct * f); return [1 - l, l]; })
    : [[1, 0], [1 - M0.noClimActLambda, 0]]; // Phase 1: λ_act = 0.5 toward 0, i.e. p/2
  const skyW: number[][] = r.hasClimSky
    ? M0.lambdaCornerFactors.map((f) => { const l = Math.min(1, r.lambdaSky * f); return [1 - l, l]; })
    : [[1, 0]];
  let lo = r.p;
  let hi = r.p;
  let eLo = Infinity;
  let eHi = -Infinity;
  const [pfLo, pfHi] = M0.presenceCorners;
  for (const c of r.corners) {
    for (const wa of actW) {
      for (const ws of skyW) {
        const x = combine(c, wa, ws, 1, r.slotMin);
        lo = Math.min(lo, x.p);
        hi = Math.max(hi, x.p);
        eLo = Math.min(eLo, x.evm * pfLo);
        eHi = Math.max(eHi, x.evm * pfHi);
      }
    }
  }
  const margin = M0.marginZ * Math.sqrt((r.p * (1 - r.p)) / Math.max(1, r.nEff));
  return {
    pLow: Math.max(0, lo - margin),
    pHigh: Math.min(1, hi + margin),
    evmLow: Number.isFinite(eLo) ? eLo : 0,
    evmHigh: Number.isFinite(eHi) ? eHi : 0,
  };
}

/** Display rounding (§8.3): point to the nearest 5%, range ends outward to 5%. */
export function roundChance(p: number, pLow: number, pHigh: number): { p: number; low: number; high: number } {
  const r = (x: number) => Math.round(x * 20) / 20;
  return { p: r(p), low: Math.floor(pLow * 20 + 1e-9) / 20, high: Math.ceil(pHigh * 20 - 1e-9) / 20 };
}
