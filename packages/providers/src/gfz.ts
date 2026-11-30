import { z } from 'zod';
import { fetchRaw } from './http.ts';
import { LICENCE, baseProvenance, readJson, zodReason, type ProviderResult, type RawResponse } from './result.ts';

export const GFZ = {
  kpEnsemble: 'https://spaceweather.gfz.de/fileadmin/Kp-Forecast/CSV/kp_product_file_FORECAST_PAGER_SWIFT_LAST.json',
  hp30Ensemble: 'https://spaceweather.gfz.de/fileadmin/SW-Monitor/hp30_product_file_FORECAST_HP30_SWIFT_DRIVEN_LAST.json',
  /** Kp/Hp30 nowcast and definitive values (CC BY 4.0). `status=def` keeps definitive values only. */
  index: (index: 'Kp' | 'Hp30', start: string, end: string, definitiveOnly = false) =>
    `https://kp.gfz.de/app/json/?start=${start}&end=${end}&index=${index}${definitiveOnly ? '&status=def' : ''}`,
} as const;
const PROVIDER = 'GFZ Potsdam';

// ─── Ensemble forecasts (pandas column-oriented JSON) ────────────────────────────────────────

const columnSchema = z.record(z.string(), z.union([z.number(), z.string(), z.null()]));
const ensembleSchema = z.record(z.string(), columnSchema).refine((o) => 'Time (UTC)' in o, { message: 'missing "Time (UTC)" column' });

export interface GfzEnsemble {
  /** Row start times, ISO UTC. */
  times: string[];
  /** members[m][row] */
  members: (number | null)[][];
  memberNames: string[];
}

/** "30-11-2026 03:00" → "2026-11-30T03:00:00Z" */
export function parseGfzTime(s: string): string | null {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})$/.exec(s.trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00Z` : null;
}

/**
 * GFZ Kp (3-h) or Hp30 (30-min) ensemble file. Members are the `kp_N` / `hp30_N` columns. The file
 * states no issue time, so issuedAt comes from the HTTP Last-Modified header when present.
 */
export function parseGfzEnsemble(raw: RawResponse, kind: 'kp' | 'hp30'): ProviderResult<GfzEnsemble> {
  const product = raw.url.split('/').at(-1) ?? kind;
  const lastModified = raw.headers['last-modified'];
  const lmMs = lastModified ? Date.parse(lastModified) : NaN; // a malformed header gives NaN, never a throw
  const issuedAt = Number.isFinite(lmMs) ? new Date(lmMs).toISOString().replace('.000Z', 'Z') : null;
  const provenance = {
    ...baseProvenance(raw, PROVIDER, product, LICENCE.gfzForecast),
    issuedAt,
    ...(issuedAt ? { issuedAtBasis: 'published-header' as const } : {}),
    model: 'GFZ SWIFT-driven ensemble',
  };
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: j.reason, provenance };
  const parsed = ensembleSchema.safeParse(j.json);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const cols = parsed.data;
  const timeCol = cols['Time (UTC)']!;
  const rowKeys = Object.keys(timeCol).sort((a, b) => Number(a) - Number(b));
  const times = rowKeys.map((k) => parseGfzTime(String(timeCol[k])));
  if (times.some((t) => t === null)) return { ok: false, reason: 'unparseable time in "Time (UTC)"', provenance };
  const memberNames = Object.keys(cols)
    .filter((k) => new RegExp(`^${kind}_\\d+$`).test(k))
    .sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]));
  if (memberNames.length === 0) return { ok: false, reason: `no ${kind}_N member columns`, provenance };
  const members = memberNames.map((name) =>
    rowKeys.map((k) => {
      const v = cols[name]![k];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }),
  );
  const value = { times: times as string[], members, memberNames };
  const note = issuedAt ? 'Issue time taken from the file\'s HTTP Last-Modified header; the file itself states none.' : 'The file states no issue time.';
  return { ok: true, value, provenance: { ...provenance, validFrom: value.times[0] ?? null, validTo: value.times.at(-1) ?? null, note } };
}

// ─── kp.gfz.de index API ─────────────────────────────────────────────────────────────────────

const indexSchema = z.object({
  datetime: z.array(z.string()),
  status: z.array(z.string()).optional(),
  meta: z.object({ license: z.string().optional() }).passthrough().optional(),
}).catchall(z.unknown());

export interface IndexValue {
  time: string;
  value: number;
  status: 'def' | 'pre' | 'now' | string;
}

export function parseGfzIndex(raw: RawResponse, index: 'Kp' | 'Hp30'): ProviderResult<IndexValue[]> {
  const provenance = baseProvenance(raw, PROVIDER, `kp.gfz.de ${index}`, LICENCE.gfzIndex);
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: j.reason, provenance };
  const parsed = indexSchema.safeParse(j.json);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const values = z.array(z.number().nullable()).safeParse(parsed.data[index]);
  if (!values.success || values.data.length !== parsed.data.datetime.length) {
    return { ok: false, reason: `"${index}" array missing or not aligned with "datetime"`, provenance };
  }
  const status = parsed.data.status;
  const value: IndexValue[] = [];
  parsed.data.datetime.forEach((time, i) => {
    const v = values.data[i];
    if (v !== null && v !== undefined && v >= 0) value.push({ time, value: v, status: status?.[i] ?? 'unknown' });
  });
  const licence = parsed.data.meta?.license ?? provenance.licence;
  return { ok: true, value, provenance: { ...provenance, licence, validFrom: value[0]?.time ?? null, validTo: value.at(-1)?.time ?? null } };
}

export const fetchGfzKpEnsemble = async () => parseGfzEnsemble(await fetchRaw(GFZ.kpEnsemble), 'kp');
export const fetchGfzHp30Ensemble = async () => parseGfzEnsemble(await fetchRaw(GFZ.hp30Ensemble), 'hp30');
export const fetchGfzIndex = async (index: 'Kp' | 'Hp30', start: string, end: string, definitiveOnly = false) =>
  parseGfzIndex(await fetchRaw(GFZ.index(index, start, end, definitiveOnly)), index);
