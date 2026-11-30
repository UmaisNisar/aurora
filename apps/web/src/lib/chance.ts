import { roundChance } from '@aurora/core';

/**
 * How a sighting chance is shown (PRODUCT_SPEC sections 3 and 8). Every chance is Experimental and
 * the range is ALWAYS shown with the point. When the range is so wide that it says almost nothing
 * (≥ 60 points), "very uncertain" is added and the briefing explains why.
 * Values that round to 0 read "<5": we cannot honestly claim zero.
 */
export const WIDE_RANGE = 0.6;

export type ChanceDisplay =
  | { kind: 'missing'; point: '—'; range: null; detail: 'No estimate'; text: string; spoken: string }
  | {
      kind: 'range' | 'wide';
      /** "~75%" or "<5%". */
      point: string;
      /** "0–100%", "<5–15%", or "<5%" when both ends round to 0. */
      range: string;
      /** Second line on compact surfaces: "25–60%" or "0–100% · very uncertain". */
      detail: string;
      /** One line: "~45% (25–60%)" or "~75% · range 0–100%, very uncertain". */
      text: string;
      spoken: string;
    };

export function chanceDisplay(p: number | null, pLow: number | null, pHigh: number | null): ChanceDisplay {
  if (p === null || pLow === null || pHigh === null) {
    return { kind: 'missing', point: '—', range: null, detail: 'No estimate', text: 'No estimate', spoken: 'no chance estimate' };
  }
  const r = roundChance(p, pLow, pHigh);
  const pct = (x: number) => Math.round(x * 100);
  const end = (x: number) => (pct(x) === 0 ? '<5' : String(pct(x)));
  const say = (x: number) => (pct(x) === 0 ? 'under 5' : String(pct(x)));
  const point = `${end(r.p) === '<5' ? '' : '~'}${end(r.p)}%`;
  const spokenPoint = pct(r.p) === 0 ? 'under 5 percent' : `about ${pct(r.p)} percent`;
  const same = end(r.low) === end(r.high);
  const range = same ? `${end(r.low)}%` : `${end(r.low)}–${end(r.high)}%`;
  const spokenRange = same ? `${say(r.low)} percent` : `${say(r.low)} to ${say(r.high)} percent`;
  if (pHigh - pLow >= WIDE_RANGE) {
    return {
      kind: 'wide', point, range,
      detail: `${range} · very uncertain`,
      text: `${point} · range ${range}, very uncertain`,
      spoken: `${spokenPoint}, range ${spokenRange}, very uncertain, experimental`,
    };
  }
  return {
    kind: 'range', point, range, detail: range,
    text: `${point} (${range})`,
    spoken: `${spokenPoint}, range ${spokenRange}, experimental`,
  };
}
