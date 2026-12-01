// Activity climatology input: GFZ definitive Kp. The raw 1990–now file is 3.6 MB; the phone gets a compact
// copy (data/bundles/kp-history.json, ~0.1 MB) holding exactly the same definitive values.
import { parseGfzIndex, type RawResponse, type SourceProvenance } from '../../providers/src/index.ts';
import { BLOCK_MS, isoZ } from './grid.ts';

/** Definitive Kp by 3-hour block start (ms), plus the provenance of the file it came from. */
export interface KpHistory {
  byTime: Map<number, number>;
  provenance: SourceProvenance;
}

/** What `npm run bundles` writes to data/bundles/kp-history.json. */
export interface KpHistoryFile {
  schema: 1;
  /** Block start of the first character of `values`. */
  start: string;
  stepHours: 3;
  /** Every distinct Kp value in the file, exactly as GFZ gave it. */
  levels: number[];
  /** One character per 3-hour block: '0' + index into `levels`, or '.' where GFZ has no definitive value. */
  values: string;
  provenance: SourceProvenance;
}

const NONE = '.';
const BASE = 48; // '0'; 28 levels reach 'K', no JSON escapes needed

/** GFZ definitive values only (status "def"); null if the response is unusable. */
export function kpHistoryFromRaw(raw: RawResponse): KpHistory | null {
  const r = parseGfzIndex(raw, 'Kp');
  if (!r.ok) return null;
  return { byTime: new Map(r.value.filter((v) => v.status === 'def').map((v) => [Date.parse(v.time), v.value])), provenance: r.provenance };
}

/** Compact copy of every value from `fromMs` on. Throws on a time off the 3-hour grid (it could not be stored). */
export function encodeKpHistory(h: KpHistory, fromMs: number): KpHistoryFile {
  const times = [...h.byTime.keys()].filter((t) => t >= fromMs).sort((a, b) => a - b);
  const start = times[0];
  if (start === undefined) throw new Error('Kp history: no values to encode');
  const levels = [...new Set(times.map((t) => h.byTime.get(t)!))].sort((a, b) => a - b);
  if (levels.length > 40) throw new Error(`Kp history: ${levels.length} distinct values, expected Kp thirds`);
  const off = times.find((t) => (t - start) % BLOCK_MS !== 0);
  if (off !== undefined) throw new Error(`Kp history: ${isoZ(off)} is not on the 3-hour grid`);
  const chars = new Array<string>((times.at(-1)! - start) / BLOCK_MS + 1).fill(NONE);
  for (const t of times) chars[(t - start) / BLOCK_MS] = String.fromCharCode(BASE + levels.indexOf(h.byTime.get(t)!));
  return { schema: 1, start: isoZ(start), stepHours: 3, levels, values: chars.join(''), provenance: h.provenance };
}

const decoded = new WeakMap<KpHistoryFile, KpHistory>();

export function decodeKpHistory(f: KpHistoryFile): KpHistory {
  const hit = decoded.get(f);
  if (hit) return hit;
  if (f.schema !== 1 || f.stepHours !== 3) throw new Error('Kp history: unsupported file format');
  const start = Date.parse(f.start);
  const byTime = new Map<number, number>();
  for (let i = 0; i < f.values.length; i++) {
    const c = f.values.charCodeAt(i);
    if (c === NONE.charCodeAt(0)) continue;
    const v = f.levels[c - BASE];
    if (v === undefined) throw new Error(`Kp history: bad character at ${i}`);
    byTime.set(start + i * BLOCK_MS, v);
  }
  const h = { byTime, provenance: f.provenance };
  decoded.set(f, h);
  return h;
}
