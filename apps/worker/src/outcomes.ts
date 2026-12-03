import type { Hono } from 'hono';
import { z } from 'zod';
import { OUTCOME_NIGHTS_BACK, OUTCOME_WRITES_PER_NIGHT, bearer, tokenMatches } from './device-store.ts';
import { authorised } from './devices.ts';
import { readCapped } from './fetcher.ts';
import { isoNoMs, utcDay, type Bindings, type Deps } from './types.ts';

/** SWPC OVATION nowcast, passed through as the provider sends it. */
export const OVATION_URL = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const OVATION_TIMEOUT_MS = 15_000;

/**
 * Outcome reports (methodology §12.1), opt-in on the phone, sent by a registered device. One KV write each and no
 * list(): `outcome:<night>:<deviceId>` holds that device's reports for the night by site, so a repeat of the same
 * report costs nothing and a changed one overwrites (dedupe). At most OUTCOME_WRITES_PER_NIGHT writes per key (which
 * also caps the sites at 3), nights from the last OUTCOME_NIGHTS_BACK UTC days only. Per-site keys could not be
 * counted without a list() or a second write.
 */
export const outcomePrefix = (night: string) => `outcome:${night}:`;
const OUTCOME_MAX_BODY = 1024;
interface OutcomeDoc {
  v: 1;
  writes: number;
  reports: Record<string, Record<string, unknown>>;
}

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d));
const outcomeBody = z.object({
  siteId: z.string().regex(/^on-\d{4}$/),
  night: isoDay,
  eye: z.boolean(),
  camera: z.enum(['yes', 'no', 'not-tried']),
  sky: z.enum(['clear', 'partly', 'clouded']),
  methodVersion: z.string().regex(/^[A-Za-z0-9._-]{1,20}$/),
  stateShown: z.enum(['cant-tell', 'not-worth', 'developing', 'possible', 'promising', 'strong', 'exceptional']),
  pShown: z.number().min(0).max(1).nullable(),
  expedition: z.boolean(),
}).strict();

const noStore = { 'Cache-Control': 'no-store' };

export function outcomeRoutes(app: Hono<{ Bindings: Bindings }>, deps: Deps) {
  // Streamed through untouched: the body is never read or parsed here, so its size costs no Worker CPU.
  app.get('/v1/ovation', async (c) => {
    let res: Response;
    try {
      res = await deps.fetch(OVATION_URL, { headers: { 'user-agent': 'aurora-worker (non-commercial research)' }, signal: AbortSignal.timeout(OVATION_TIMEOUT_MS) });
    } catch (err) {
      deps.log(JSON.stringify({ route: 'ovation', upstream: 'network error', name: (err as Error).name }));
      return c.json({ error: 'nowcast unavailable' }, 502, noStore);
    }
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel();
      deps.log(JSON.stringify({ route: 'ovation', upstream: `HTTP ${res.status}` }));
      return c.json({ error: 'nowcast unavailable' }, 502, noStore);
    }
    // SWPC updates OVATION about every 5 minutes and sends max-age=60.
    return new Response(res.body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' } });
  });

  app.post('/v1/devices/:id/outcomes', async (c) => {
    const auth = await authorised(c);
    if (!auth) return c.json({ error: 'unauthorized' }, 401, noStore);
    if (!/^application\/json(;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'unsupported media type' }, 415, noStore);
    const raw = await readCapped(c.req.raw, OUTCOME_MAX_BODY);
    if (raw === null) return c.json({ error: 'request too large' }, 413, noStore);
    let parsed: ReturnType<typeof outcomeBody.safeParse>;
    try {
      parsed = outcomeBody.safeParse(JSON.parse(raw));
    } catch {
      return c.json({ error: 'invalid report' }, 400, noStore);
    }
    if (!parsed.success) return c.json({ error: 'invalid report' }, 400, noStore);
    const report = parsed.data;
    const now = deps.now();
    const today = Date.parse(`${utcDay(now)}T00:00:00Z`);
    const night = Date.parse(`${report.night}T00:00:00Z`);
    if (night > today || today - night > OUTCOME_NIGHTS_BACK * 86_400_000) return c.json({ error: 'invalid report' }, 400, noStore);
    const kv = c.env.AURORA_KV;
    const key = `${outcomePrefix(report.night)}${auth.id}`;
    let doc: OutcomeDoc = { v: 1, writes: 0, reports: {} };
    try {
      const stored = JSON.parse((await kv.get(key)) ?? 'null') as OutcomeDoc | null;
      if (stored?.v === 1) doc = stored;
    } catch {
      // unreadable: start again
    }
    const { receivedAt: _r, ...prev } = doc.reports[report.siteId] ?? {};
    if (JSON.stringify(prev) === JSON.stringify(report)) return c.body(null, 204, noStore); // a repeat: nothing to write
    if (doc.writes >= OUTCOME_WRITES_PER_NIGHT) return c.json({ error: 'report limit reached for this night' }, 429, noStore);
    // No IP or position: the site id and the night are the only place and time stored.
    await kv.put(key, JSON.stringify({ v: 1, writes: doc.writes + 1, reports: { ...doc.reports, [report.siteId]: { ...report, receivedAt: isoNoMs(now) } } }));
    deps.log(JSON.stringify({ route: 'outcomes', stored: true }));
    return c.body(null, 204, noStore);
  });

  app.get('/v1/admin/outcomes', async (c) => {
    // Deny by default: no ADMIN_TOKEN configured means nobody is admin.
    if (!(await tokenMatches(bearer(c.req.header('authorization')), c.env.ADMIN_TOKEN))) return c.json({ error: 'unauthorized' }, 401, noStore);
    const q = z.object({ night: isoDay }).safeParse({ night: c.req.query('night') });
    if (!q.success) return c.json({ error: 'invalid night' }, 400, noStore);
    const kv = c.env.AURORA_KV;
    const { keys } = await kv.list({ prefix: outcomePrefix(q.data.night) });
    // Reports only, without the device ids in the keys.
    const outcomes = (await Promise.all(keys.map((k) => kv.get(k.name)))).flatMap((v) => {
      try {
        const doc = JSON.parse(v ?? 'null') as OutcomeDoc | null;
        return doc?.v === 1 ? Object.values(doc.reports) : [];
      } catch {
        return [];
      }
    });
    return c.json({ night: q.data.night, count: outcomes.length, outcomes }, 200, noStore);
  });
}
