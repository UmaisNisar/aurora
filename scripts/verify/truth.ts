// Truth for the forecast log (methodology §12.2): GFZ Kp (activity) and ERA5 cloud layers (sky). Node scripts only,
// never the Worker. Fetched truth is cached as new files under truth/ on the forecast-log branch; a file is written
// once its UTC day is complete for that source and is never edited (scripts/verify/README.md).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { GFZ, OPEN_METEO, fetchRaw, omForm, parseGfzIndex, parseOpenMeteo, rateLimitInfo } from '../../packages/providers/src/index.ts';
import type { CloudTruth, KpTruth } from '../../packages/verification/src/index.ts';

const DAY = 86_400_000;
export const SKY_LAYERS = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'] as const;
/** Open-Meteo bills one call per location for up to 14 days and 10 variables. */
export const OM_MAX_DAYS = 14;
/** Day chunks fetched per run, oldest first; a longer backlog continues on the next run. */
export const OM_MAX_CHUNKS = 2;
const OM_MAX_LOCATIONS = 100;

export interface KpDayFile {
  source: string; day: string; status: 'definitive' | 'provisional'; retrievedAt: string;
  /** The eight 3-h blocks of the UTC day, with GFZ's own status ("def", "pre", …). */
  values: { blockStart: string; kp: number; status: string }[];
}
export interface SkySite { lat: number; lon: number; gridLat: number; gridLon: number; low: number[]; mid: number[]; high: number[] }
/** Hourly layers (percent) for hours 00–23 UTC of `day`, per site id. Only sites with all 72 values are written. */
export interface SkyDayFile { source: string; model: 'era5'; day: string; retrievedAt: string; sites: Record<string, SkySite> }

export interface TruthCache { kp: Map<string, { definitive?: KpDayFile; provisional?: KpDayFile }>; sky: SkyDayFile[]; unreadable: string[] }
export type Coords = ReadonlyMap<string, { lat: number; lon: number }>;

export const dayOf = (iso: string) => new Date(Math.floor(Date.parse(iso) / DAY) * DAY).toISOString().slice(0, 10);
const nums = (x: unknown, n: number) => Array.isArray(x) && x.length === n && x.every((v) => typeof v === 'number');

/** Every truth file under `<dir>/truth/` of each dir (a dir given twice is read once). Unreadable files are listed, not used. */
export function loadTruth(dirs: readonly string[]): TruthCache {
  const cache: TruthCache = { kp: new Map(), sky: [], unreadable: [] };
  for (const dir of [...new Set(dirs.map((d) => resolve(d)))]) {
    for (const kind of ['kp', 'sky'] as const) {
      const sub = join(dir, 'truth', kind);
      if (!existsSync(sub)) continue;
      for (const name of readdirSync(sub).filter((f) => f.endsWith('.json')).sort()) {
        let f: KpDayFile & SkyDayFile;
        try { f = JSON.parse(readFileSync(join(sub, name), 'utf8')); } catch { cache.unreadable.push(`${kind}/${name}`); continue; }
        if (kind === 'kp' && (f.status === 'definitive' || f.status === 'provisional') && Array.isArray(f.values)) {
          cache.kp.set(f.day, { ...cache.kp.get(f.day), [f.status]: f });
        } else if (kind === 'sky' && f.model === 'era5' && f.sites && Object.values(f.sites).every((s) => nums(s.low, 24) && nums(s.mid, 24) && nums(s.high, 24))) {
          cache.sky.push(f);
        } else cache.unreadable.push(`${kind}/${name}`);
      }
    }
  }
  return cache;
}

/** The cache as the matcher's truth rows. A day with a definitive file uses it alone. */
export function truthRows(cache: TruthCache): { kp: KpTruth[]; cloud: CloudTruth[] } {
  const kp = [...cache.kp.values()].flatMap((d) => {
    const f = d.definitive ?? d.provisional!;
    return f.values.map((v) => ({ blockStart: v.blockStart, kp: v.kp, provisional: f.status === 'provisional' }));
  });
  const cloud = cache.sky.flatMap((f) => Object.entries(f.sites).flatMap(([siteId, s]) => s.low.map((low, h) => ({
    siteId, time: `${f.day}T${String(h).padStart(2, '0')}:00:00Z`, lowPct: low, midPct: s.mid[h]!, highPct: s.high[h]!, provisional: false,
  }))));
  return { kp, cloud };
}

/** Writes a new file (a string as is, anything else as JSON); refuses to replace one (truth and reports are add-only). */
export function writeNew(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 1) + '\n', { encoding: 'utf8', flag: 'wx' });
}

export interface FetchResult<T> { files: T[]; requests: number; weightedCalls: number; failures: string[] }

/** GFZ Kp for `days` (ascending, complete UTC days) in one request. A day is returned only with all eight blocks. */
export async function fetchKpDays(days: readonly string[], fetchImpl?: typeof fetch): Promise<FetchResult<KpDayFile>> {
  if (!days.length) return { files: [], requests: 0, weightedCalls: 0, failures: [] };
  const raw = await fetchRaw(GFZ.index('Kp', `${days[0]}T00:00:00Z`, `${days.at(-1)}T21:00:00Z`), { fetchImpl });
  const parsed = parseGfzIndex(raw, 'Kp');
  if (!parsed.ok) return { files: [], requests: 1, weightedCalls: 0, failures: [`GFZ Kp: ${parsed.reason}`.slice(0, 200)] };
  const files: KpDayFile[] = [];
  for (const day of days) {
    const values = parsed.value.filter((v) => v.time.startsWith(day)).map((v) => ({ blockStart: v.time, kp: v.value, status: v.status }));
    if (values.length !== 8) continue;
    const status = values.every((v) => v.status === 'def') ? 'definitive' : 'provisional';
    files.push({ source: 'GFZ Potsdam Kp, kp.gfz.de (CC BY 4.0)', day, status, retrievedAt: raw.retrievedAt, values });
  }
  return { files, requests: 1, weightedCalls: 0, failures: [] };
}

/**
 * ERA5 low/mid/high cloud at the sites each day needs, from the Open-Meteo archive. Days are fetched in chunks of
 * ≤ 14 days (at most OM_MAX_CHUNKS a run) and ≤ 100 locations per request. A site-day with any null hour (ERA5 is
 * about 5–6 days behind) is "no truth yet": it is left out and asked for again on a later run.
 */
export async function fetchSkyDays(need: ReadonlyMap<string, ReadonlySet<string>>, coords: Coords, fetchImpl?: typeof fetch): Promise<FetchResult<SkyDayFile>> {
  const out: FetchResult<SkyDayFile> = { files: [], requests: 0, weightedCalls: 0, failures: [] };
  const days = [...need.keys()].sort();
  const chunks: string[][] = [];
  for (const d of days) {
    const cur = chunks.at(-1);
    if (cur && (Date.parse(d) - Date.parse(cur[0]!)) / DAY < OM_MAX_DAYS) cur.push(d); else chunks.push([d]);
  }
  for (const chunk of chunks.slice(0, OM_MAX_CHUNKS)) {
    const ids = [...new Set(chunk.flatMap((d) => [...need.get(d)!]))].filter((id) => coords.has(id)).sort();
    const byDay = new Map<string, Record<string, SkySite>>(chunk.map((d) => [d, {}]));
    let retrievedAt = '';
    for (let i = 0; i < ids.length; i += OM_MAX_LOCATIONS) {
      const batch = ids.slice(i, i + OM_MAX_LOCATIONS);
      const params = { hourly: SKY_LAYERS.join(','), start_date: chunk[0]!, end_date: chunk.at(-1)!, models: 'era5' };
      const raw = await fetchRaw(OPEN_METEO.archive, { form: omForm(batch.map((id) => coords.get(id)!), params), fetchImpl });
      out.requests++;
      const spanDays = (Date.parse(chunk.at(-1)!) - Date.parse(chunk[0]!)) / DAY + 1;
      out.weightedCalls += rateLimitInfo(raw.headers).cost ?? batch.length * Math.ceil(spanDays / OM_MAX_DAYS);
      const parsed = parseOpenMeteo(raw, 'ERA5 archive');
      if (!parsed.ok || parsed.value.length !== batch.length) {
        out.failures.push(`Open-Meteo ERA5 ${chunk[0]}..${chunk.at(-1)}: ${parsed.ok ? `HTTP ${raw.status}, location count differs` : parsed.reason}`.slice(0, 200));
        continue;
      }
      retrievedAt = raw.retrievedAt;
      parsed.value.forEach((loc, k) => {
        const id = batch[k]!;
        for (const day of chunk) {
          if (!need.get(day)!.has(id)) continue;
          const at = loc.times.map((t, j) => (t.startsWith(day) ? j : -1)).filter((j) => j >= 0);
          const layer = (v: string) => at.map((j) => loc.series[v]?.[j] ?? null);
          const [low, mid, high] = SKY_LAYERS.map(layer) as [(number | null)[], (number | null)[], (number | null)[]];
          if (at.length !== 24 || [low, mid, high].some((s) => s.some((x) => x === null))) continue;
          byDay.get(day)![id] = { ...coords.get(id)!, gridLat: loc.latitude, gridLon: loc.longitude, low: low as number[], mid: mid as number[], high: high as number[] };
        }
      });
    }
    for (const [day, sites] of byDay) {
      if (Object.keys(sites).length) out.files.push({ source: 'Open-Meteo historical weather API (ERA5, CC BY 4.0)', model: 'era5', day, retrievedAt, sites });
    }
  }
  return out;
}
