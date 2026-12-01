// Fetch provider responses once and save them verbatim with a manifest. Usage (npx tsx):
//   scripts/capture.ts recorded         → data/raw/recorded-<UTC stamp>/
//   scripts/capture.ts replay <id|all>  → data/raw/<replay id>/
//   scripts/capture.ts clim-kp          → data/raw/gfz-kp-definitive/ (shared activity climatology)
// Keyless endpoints only. Open-Meteo usage is read from X-RateLimit-Cost and capped per run.
// Live-equivalent requests come from sectionRequests (@aurora/bundle), the same list the server uses.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { climRequests, pointsFor, sectionRequests, type Point, type RequestSpec } from '../packages/bundle/src/index.ts';
import { GFZ, OPEN_METEO, SKY_VARS, SWPC, omForm, rateLimitInfo, type RawResponse } from '../packages/providers/src/index.ts';
import { ECMWF_LAG_H, REPLAYS, SLOTS, type ReplayDef } from './lib/config.ts';
import { fetchRawNode } from './lib/fetch-node.ts';
import { DAY, HOUR, SLOT_MS, isoZ, latestRunBefore, makeGrid } from './lib/grid.ts';
import { RawStore } from './lib/raw-store.ts';

const ROOT = join(import.meta.dirname, '..');
const OM_BUDGET_PER_RUN = 1_200;
let omUsed = 0;

const loadPoints = (): Point[] => pointsFor((JSON.parse(readFileSync(join(ROOT, 'data/sites/seed-sites.json'), 'utf8')) as { sites: Point[] }).sites);

async function get(store: RawStore, key: string, url: string, ext = 'json'): Promise<RawResponse> {
  const raw = await fetchRawNode(url);
  store.save(key, raw, ext);
  console.log(`${raw.status} ${key} (${raw.body.length} B)`);
  return raw;
}

/** One Open-Meteo POST for all points (≤100). Stops the run before the per-run budget is exceeded. */
async function om(store: RawStore, spec: RequestSpec): Promise<void> {
  if (omUsed + spec.estimatedCost > OM_BUDGET_PER_RUN) throw new Error(`Open-Meteo budget for this run reached (${omUsed} used)`);
  const raw = await fetchRawNode(spec.url, { form: spec.form });
  store.save(spec.key, raw);
  const { cost, remaining } = rateLimitInfo(raw.headers);
  omUsed += cost ?? spec.estimatedCost;
  console.log(`${raw.status} ${spec.key} cost=${cost} remaining/min=${remaining} total=${omUsed.toFixed(1)}`);
  if (raw.status !== 200) console.log(`   ${raw.body.slice(0, 200)}`);
  if (remaining !== null && remaining < 200) await new Promise((r) => setTimeout(r, 61_000));
  else await new Promise((r) => setTimeout(r, 1_500));
}

/** A request from sectionRequests: Open-Meteo batches (with a form) go through the budget guard. */
const fetchSpec = (store: RawStore, spec: RequestSpec) => (spec.form ? om(store, spec) : get(store, spec.key, spec.url, spec.url.endsWith('.txt') ? 'txt' : 'json'));

const day = (ms: number) => isoZ(ms).slice(0, 10);

async function captureRecorded() {
  const now = Date.now();
  const nowIso = isoZ(now);
  const stamp = `${nowIso.slice(0, 16).replace(/[-:]/g, '')}Z`;
  const store = new RawStore(join(ROOT, 'data/raw', `recorded-${stamp}`));
  const points = loadPoints();
  store.save('points', { url: 'data/sites/seed-sites.json', requestBody: null, status: 200, retrievedAt: nowIso, headers: {}, body: JSON.stringify(points) });

  for (const spec of sectionRequests('space', nowIso, points)) await fetchSpec(store, spec);
  // Captured for later phases (nowcast, Phase 3); the builder does not read these.
  await get(store, 'swpc-kp-observed', SWPC.kpObserved);
  await get(store, 'gfz-hp30-ensemble', GFZ.hp30Ensemble);
  await get(store, 'gfz-kp-recent', GFZ.index('Kp', isoZ(now - 3 * DAY), nowIso));
  await get(store, 'om-meta-cmc_gem_gdps', OPEN_METEO.meta('cmc_gem_gdps'));
  for (const spec of [...sectionRequests('sky', nowIso, points), ...sectionRequests('ens', nowIso, points)]) await fetchSpec(store, spec);
  for (const spec of climRequests(nowIso, points)) await fetchSpec(store, spec);
  console.log(`done: ${store.dir} (Open-Meteo ${omUsed.toFixed(1)})`);
}

async function captureReplay(def: ReplayDef) {
  const store = new RawStore(join(ROOT, 'data/raw', def.id));
  const points = loadPoints();
  const ref = Date.parse(def.referenceNow);
  const g = makeGrid(def.referenceNow, SLOTS);
  const end = g.slotStart + SLOTS * SLOT_MS;
  store.save('points', { url: 'data/sites/seed-sites.json', requestBody: null, status: 200, retrievedAt: isoZ(Date.now()), headers: {}, body: JSON.stringify(points) });

  await get(store, 'gfz-kp-def', GFZ.index('Kp', isoZ(g.blockStart - DAY), isoZ(end), true));
  await get(store, 'gfz-hp30-def', GFZ.index('Hp30', isoZ(ref - 30 * HOUR), isoZ(ref), true));
  const months = new Set([ref - 3 * DAY, ref].map((ms) => isoZ(ms).slice(0, 7).replace('-', '')));
  for (const m of months) await get(store, `swpc-alerts-archive-${m}`, SWPC.alertsArchive(m), 'html');

  const run = latestRunBefore(def.referenceNow, ECMWF_LAG_H);
  const hours = Math.ceil((end - Date.parse(`${run}:00Z`)) / HOUR) + 1;
  const batch = (key: string, url: string, params: Record<string, string>): RequestSpec => ({ key, url, form: omForm(points, params), estimatedCost: points.length * 6 });
  await om(store, batch('om-ecmwf-run', OPEN_METEO.singleRuns, { hourly: SKY_VARS.join(','), models: 'ecmwf_ifs', run, forecast_hours: String(hours) }));
  const range = { start_date: day(g.slotStart), end_date: day(end) };
  await om(store, batch('om-previous-runs', OPEN_METEO.previousRuns, {
    hourly: 'cloud_cover_previous_day1,cloud_cover_previous_day2',
    models: 'gem_seamless,gfs_seamless',
    ...range,
  }));
  await om(store, batch('om-era5', OPEN_METEO.archive, { hourly: 'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high', models: 'era5', ...range }));
  for (const spec of climRequests(def.referenceNow, points)) await fetchSpec(store, spec);
  console.log(`done: ${store.dir} (Open-Meteo ${omUsed.toFixed(1)})`);
}

async function captureClimKp() {
  const store = new RawStore(join(ROOT, 'data/raw', 'gfz-kp-definitive'));
  await get(store, 'gfz-kp-def-1990-now', GFZ.index('Kp', '1990-01-01T00:00:00Z', isoZ(Math.floor(Date.now() / DAY) * DAY), true));
}

const [mode, arg] = process.argv.slice(2);
if (mode === 'recorded') await captureRecorded();
else if (mode === 'clim-kp') await captureClimKp();
else if (mode === 'replay') {
  const defs = arg === 'all' ? REPLAYS : REPLAYS.filter((r) => r.id === arg);
  if (defs.length === 0) throw new Error(`unknown replay ${arg}; known: ${REPLAYS.map((r) => r.id).join(', ')}`);
  for (const d of defs) await captureReplay(d);
} else {
  console.log('usage: capture.ts recorded | replay <id|all> | clim-kp');
  process.exitCode = 1;
}
