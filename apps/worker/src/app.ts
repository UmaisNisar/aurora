import { Hono } from 'hono';
import { z } from 'zod';
import type { SectionId, ServiceStatus } from '../../../packages/bundle/src/snapshot.ts';
import { SNAPSHOT_CONTENT_TYPE } from '../../../packages/bundle/src/snapshot-codec.ts';
import { readCapped } from './fetcher.ts';
import { omCostKey } from './scheduled.ts';
import { SECTIONS, isoNoMs, snapKey, utcDay, type Bindings, type Deps, type SnapMeta } from './types.ts';

const CACHE_SECONDS: Record<SectionId, number> = { space: 60, sky: 600, ens: 600, clim1: 3600, clim2: 3600, clim3: 3600 };

/** Drive-time cells: 0.05° grid centres, inside Ontario and its neighbours (the only area the sites serve). */
export const CELL_STEP = 0.05;
export const CELL_BOUNDS = { minLat: 41, maxLat: 57, minLon: -96, maxLon: -74 } as const;
export const ORS_MATRIX_URL = 'https://api.openrouteservice.org/v2/matrix/driving-car';
/**
 * openrouteservice allows 500 matrix requests a day, but each miss costs two KV writes (counter + cache) and the
 * cron needs ~240 of KV Free's 1,000 writes a day (scheduled.ts), so new cells stop at 300 (≤ 600 writes).
 */
export const ORS_DAILY_STOP = 300;
const STATUS_CACHE_MS = 60_000;
/**
 * Snapshots are held in memory per isolate for this long, so KV reads are bounded per isolate, not per request:
 * a flood of /v1 requests cannot use up KV Free's 100,000 reads a day, which the cron needs (the Cache API does
 * nothing on workers.dev). Every entry keeps its own retrievedAt, so serving a copy up to 60 s old never makes
 * data look fresher than it is.
 */
export const SECTION_CACHE_MS = 60_000;
/** Best-effort abuse brake, per isolate and in memory only: cache misses per client IP per hour. */
export const DT_MISSES_PER_IP_HOUR = 20;
const HOUR_MS = 3_600_000;
const MAX_TRACKED_IPS = 10_000;
const DT_MAX_BODY = 200;
const DT_TTL_SECONDS = 30 * 24 * 3600;
const ORS_TIMEOUT_MS = 15_000;
const ORS_MAX_BYTES = 256 * 1024;
const ORS_ATTRIBUTION = '© openrouteservice.org by HeiGIT | Map data © OpenStreetMap contributors';

const sectionParam = z.object({ section: z.enum(SECTIONS as [SectionId, ...SectionId[]]) });
const dtBody = z.object({ cell: z.string().regex(/^-?\d{1,3}(\.\d{1,6})?,-?\d{1,3}(\.\d{1,6})?$/) }).strict();
const orsMatrix = z.object({ durations: z.array(z.array(z.number().nullable())).length(1) });

/** "44.35,-79.3" → canonical "44.35,-79.30", or null when off the 0.05° grid or outside CELL_BOUNDS. */
export function parseCell(raw: string): { lat: number; lon: number; id: string } | null {
  const [lat, lon] = raw.split(',').map(Number) as [number, number];
  const onGrid = (v: number) => Math.abs(v / CELL_STEP - Math.round(v / CELL_STEP)) < 1e-9;
  if (!onGrid(lat) || !onGrid(lon)) return null;
  if (lat < CELL_BOUNDS.minLat || lat > CELL_BOUNDS.maxLat || lon < CELL_BOUNDS.minLon || lon > CELL_BOUNDS.maxLon) return null;
  return { lat, lon, id: `${lat.toFixed(2)},${lon.toFixed(2)}` };
}

/** `{"cell":"lat,lon"}` → a valid cell, or null for anything else (bad JSON, extra fields, off-grid, out of bounds). */
function cellFromBody(raw: string): ReturnType<typeof parseCell> {
  try {
    const b = dtBody.safeParse(JSON.parse(raw));
    return b.success ? parseCell(b.data.cell) : null;
  } catch {
    return null;
  }
}

/** The single source row of an ORS matrix reply (seconds per destination), or null unless it has exactly `n` values. */
function durationRow(text: string, n: number): (number | null)[] | null {
  try {
    const r = orsMatrix.safeParse(JSON.parse(text));
    return r.success && r.data.durations[0]!.length === n ? r.data.durations[0]! : null;
  } catch {
    return null;
  }
}

/** Short FNV-1a hash of the site ids and coordinates, so cached drive times miss when the site list changes. */
export function sitesHash(points: readonly { id: string; lat: number; lon: number }[]): string {
  let h = 0x811c9dc5;
  for (const ch of points.map((p) => `${p.id},${p.lat},${p.lon}`).join(';')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const etagMatches = (header: string | undefined, etag: string) =>
  !!header && header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag || t.trim() === '*');

export function createApp(deps: Deps) {
  const app = new Hono<{ Bindings: Bindings }>();
  // index.ts builds the app once at module load, so these live per isolate.
  const dtPrefix = `dt:v1:${sitesHash(deps.points)}:`;
  let statusCache: { at: number; status: ServiceStatus } | null = null;
  type Head = { value: ArrayBuffer | null; metadata: SnapMeta | null };
  const sectionCache = new Map<SectionId, { at: number; head: Promise<Head> }>();
  /** One KV read per section per isolate per SECTION_CACHE_MS; concurrent misses share it; a failed read is not kept. */
  const readSection = (kv: Bindings['AURORA_KV'], section: SectionId, nowMs: number): Promise<Head> => {
    const hit = sectionCache.get(section);
    if (hit && nowMs - hit.at < SECTION_CACHE_MS) return hit.head;
    const head = kv.getWithMetadata<SnapMeta>(snapKey(section), 'arrayBuffer');
    sectionCache.set(section, { at: nowMs, head });
    head.catch(() => sectionCache.delete(section));
    return head;
  };
  const misses = new Map<string, { start: number; n: number }>();
  /** True if this IP may cause another ORS call this hour. The IP is never logged or stored outside this map. */
  const allowMiss = (ip: string, nowMs: number): boolean => {
    const w = misses.get(ip);
    if (w && nowMs - w.start < HOUR_MS) return w.n < DT_MISSES_PER_IP_HOUR ? (w.n++, true) : false;
    if (misses.size >= MAX_TRACKED_IPS) {
      for (const [k, v] of misses) if (nowMs - v.start >= HOUR_MS) misses.delete(k);
      if (misses.size >= MAX_TRACKED_IPS) misses.clear();
    }
    misses.set(ip, { start: nowMs, n: 1 });
    return true;
  };

  app.onError((err, c) => {
    deps.log(JSON.stringify({ route: c.req.routePath, error: 'unhandled', name: err.name }));
    return c.json({ error: 'internal error' }, 500);
  });
  app.notFound((c) => c.json({ error: 'not found' }, 404));

  app.get('/v1/snapshot/:section', async (c) => {
    const p = sectionParam.safeParse(c.req.param());
    if (!p.success) return c.json({ error: 'unknown section' }, 400);
    const { section } = p.data;
    const { value, metadata } = await readSection(c.env.AURORA_KV, section, deps.now().getTime());
    if (value === null) return c.json({ error: 'not found' }, 404);
    // Without metadata there is no version to name, so no ETag (a constant one would answer 304 to changed data).
    const etag = metadata?.v === 1 ? `"${section}-${metadata.at}"` : null;
    const headers: Record<string, string> = { 'Cache-Control': `public, max-age=${CACHE_SECONDS[section]}`, ...(etag ? { ETag: etag } : {}) };
    if (etag && etagMatches(c.req.header('if-none-match'), etag)) return c.body(null, 304, headers);
    // The stored bytes as they are (framed, or legacy JSON until the next cron run rewrites it): never decoded here.
    return c.body(value, 200, { ...headers, 'Content-Type': SNAPSHOT_CONTENT_TYPE });
  });

  // Built from the same per-isolate section cache as the snapshots (KV Free allows only 1,000 list() a day, so
  // none is used), and reused for 60 s.
  app.get('/v1/status', async (c) => {
    const now = deps.now();
    const headers = { 'Cache-Control': `public, max-age=${STATUS_CACHE_MS / 1000}` };
    if (statusCache && now.getTime() - statusCache.at < STATUS_CACHE_MS) return c.json(statusCache.status, 200, headers);
    const [heads, cost] = await Promise.all([
      Promise.all(SECTIONS.map((s) => readSection(c.env.AURORA_KV, s, now.getTime()))),
      c.env.AURORA_KV.get(omCostKey(utcDay(now))),
    ]);
    const sections = Object.fromEntries(SECTIONS.map((s) => [s, null])) as ServiceStatus['sections'];
    const openMeteoCostToday = Number(cost) || 0;
    for (const [i, s] of SECTIONS.entries()) {
      if (heads[i]!.value === null) continue;
      const m = heads[i]!.metadata;
      if (m?.v !== 1) {
        sections[s] = { fetchedAt: null, entries: [], failures: [] };
        continue;
      }
      sections[s] = {
        fetchedAt: m.at,
        entries: m.e.map(([key, retrievedAt, status]) => ({ key, retrievedAt, status })),
        failures: m.f.map(([key, reason]) => ({ key, reason, at: m.at })),
      };
    }
    const status: ServiceStatus = { schema: 1, now: isoNoMs(now), sections, routing: c.env.ORS_API_KEY ? 'ors' : 'unavailable', openMeteoCostToday };
    statusCache = { at: now.getTime(), status };
    return c.json(status, 200, headers);
  });

  // POST, so the cell never appears in a URL (Workers Logs record URLs). Never log the cell, any coordinate or
  // the client IP: a cell is a ~5 km approximation of where the user is.
  app.post('/v1/drive-times', async (c) => {
    if (!/^application\/json(;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'unsupported media type' }, 415);
    const raw = await readCapped(c.req.raw, DT_MAX_BODY);
    if (raw === null) return c.json({ error: 'request too large' }, 413);
    const cell = cellFromBody(raw);
    if (!cell) return c.json({ error: 'invalid cell' }, 400);
    const key = c.env.ORS_API_KEY;
    if (!key) return c.json({ routing: 'unavailable' }, 503);

    const kv = c.env.AURORA_KV;
    const cacheKey = `${dtPrefix}${cell.id}`;
    const cached = await kv.get(cacheKey);
    if (cached !== null) return c.body(cached, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=3600' });

    const nowMs = deps.now().getTime();
    if (!allowMiss(c.req.header('cf-connecting-ip') ?? 'unknown', nowMs)) {
      return c.json({ error: 'too many requests' }, 429, { 'Retry-After': '3600' });
    }

    // Budget, counted before the call so failed calls count too. KV is eventually consistent, so this
    // is approximate under bursts; the gap to the provider's 500 absorbs that.
    const counterKey = `ors:count:${utcDay(deps.now())}`;
    const used = Number((await kv.get(counterKey)) ?? '0') || 0;
    if (used >= ORS_DAILY_STOP) return c.json({ routing: 'unavailable', reason: 'daily budget' }, 503);
    await kv.put(counterKey, String(used + 1), { expirationTtl: 2 * 24 * 3600 });

    const sites = deps.points;
    let res: Response;
    try {
      res = await deps.fetch(ORS_MATRIX_URL, {
        method: 'POST',
        headers: { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          locations: [[cell.lon, cell.lat], ...sites.map((s) => [s.lon, s.lat])],
          sources: [0],
          destinations: sites.map((_, i) => i + 1),
          metrics: ['duration'],
        }),
        signal: AbortSignal.timeout(ORS_TIMEOUT_MS),
      });
    } catch (err) {
      deps.log(JSON.stringify({ route: 'drive-times', ors: 'network error', name: (err as Error).name }));
      return c.json({ error: 'routing failed' }, 502);
    }
    const text = res.status === 200 ? await readCapped(res, ORS_MAX_BYTES) : (await res.body?.cancel(), null);
    const row = text === null ? null : durationRow(text, sites.length);
    if (!row) {
      deps.log(JSON.stringify({ route: 'drive-times', ors: res.status === 200 ? 'bad response' : `HTTP ${res.status}` }));
      return c.json({ error: 'routing failed' }, 502);
    }
    const body = JSON.stringify({
      cell: cell.id,
      computedAt: isoNoMs(deps.now()),
      provider: 'openrouteservice',
      minutes: Object.fromEntries(sites.map((s, i) => [s.id, row[i] === null ? null : Math.round(row[i]! / 60)])),
      attribution: ORS_ATTRIBUTION,
    });
    await kv.put(cacheKey, body, { expirationTtl: DT_TTL_SECONDS });
    return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=3600' });
  });
  app.all('/v1/drive-times', (c) => c.json({ error: 'method not allowed' }, 405, { Allow: 'POST' }));

  return app;
}
