// SWPC's Kp forecast JSON plus its companion 3-day text, merged by one rule shared by the bundle builder and the
// Worker's alert tick, so both read the same blocks with the same issue time (knowledge: run-metadata-must-stay-paired).
import type { KpRow, ThreeDayForecast } from '../../providers/src/index.ts';

export interface SwpcKpMerge {
  /** Predicted Kp per 3-h block start (ms) from the JSON. */
  fromJson: Map<number, number>;
  /** Kp per block start from the 3-day text, only when that text may date this JSON (else empty). */
  fromText: Map<number, number>;
  /** The text's issue time when it matches the JSON, else null ("not stated"). */
  issuedAt: string | null;
  /** The text was issued no later than the JSON was retrieved. */
  textUsable: boolean;
  matches: boolean;
}

/**
 * The text may date the JSON (and fill the blocks it omits, usually the current UTC day) only if it was issued no
 * later than the JSON was retrieved and every predicted value it shares agrees. A text issued afterwards cannot
 * describe that JSON: a kept day-old JSON would otherwise take a fresh text's issue time and look fresh.
 */
export function mergeSwpcKp(rows: readonly KpRow[], three: ThreeDayForecast | null, kpRetrievedAt: string | null): SwpcKpMerge {
  const predicted = rows.filter((r) => r.kind === 'predicted');
  const kpAt = Date.parse(kpRetrievedAt ?? '');
  const textUsable = three !== null && Date.parse(three.issuedAt) <= kpAt;
  const matches = textUsable
    && predicted.every((r) => { const t = three.kp.find((k) => k.time === r.time); return !t || t.kp === r.kp; })
    && predicted.some((r) => three.kp.some((k) => k.time === r.time));
  return {
    fromJson: new Map(predicted.map((r) => [Date.parse(r.time), r.kp])),
    fromText: matches ? new Map(three!.kp.map((k) => [Date.parse(k.time), k.kp])) : new Map(),
    issuedAt: matches ? three!.issuedAt : null,
    textUsable,
    matches,
  };
}
