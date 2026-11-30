// Fetch provider responses once and save them verbatim with a manifest. Usage (npx tsx):
//   scripts/capture.ts recorded         → data/raw/recorded-<UTC stamp>/
//   scripts/capture.ts replay <id|all>  → data/raw/<replay id>/
//   scripts/capture.ts clim-kp          → data/raw/gfz-kp-definitive/ (shared activity climatology)
// Keyless endpoints only. Open-Meteo usage is read from X-RateLimit-Cost and capped per run.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GFZ, OPEN_METEO, SKY_VARS, SWPC, fetchRaw, omForm, rateLimitInfo, type RawResponse } from '../packages/providers/src/index.ts';
import { ECMWF_LAG_H, REPLAYS, SKY_CLIM, SLOTS, type ReplayDef } from './lib/config.ts';
import { DAY, HOUR, SLOT_MS, analogShiftMs, isoZ, latestRunBefore, makeGrid } from './lib/grid.ts';
import { RawStore } from './lib/raw-store.ts';

const ROOT = join(import.meta.dirname, '..');
const OM_BUDGET_PER_RUN = 1_200;
let omUsed = 0;

interface Point { id: string; lat: number; lon: number }
const loadPoints = (): Point[] =>
  (JSON.parse(readFileSync(join(ROOT, 'data/sites/seed-sites.json'), 'utf8')) as { sites: Point[] }).sites.map(({ id, lat, lon }) => ({ id, lat, lon }));

async function get(store: RawStore, key: string, url: string, ext = 'json'): Promise<RawResponse> {
  const raw = await fetchRaw(url);
  store.save(key, raw, ext);
  console.log(`${raw.status} ${key} (${raw.body.length} B)`);
  return raw;
}

/** One Open-Meteo POST for all points (≤100). Stops the run before the per-run budget is exceeded. */
async function om(store: RawStore, key: string, endpoint: string, points: Point[], params: Record<string, string>): Promise<void> {
  if (omUsed + points.length * 6 > OM_BUDGET_PER_RUN) throw new Error(`Open-Meteo budget for this run reached (${omUsed} used)`);
  const raw = await fetchRaw(endpoint, { form: omForm(points, params) });
  store.save(key, raw);
  const { cost, remaining } = rateLimitInfo(raw.headers);
  omUsed += cost ?? points.length;
  console.log(`${raw.status} ${key} cost=${cost} remaining/min=${remaining} total=${omUsed.toFixed(1)}`);
  if (raw.status !== 200) console.log(`   ${raw.body.slice(0, 200)}`);
  if (remaining !== null && remaining < 200) await new Promise((r) => setTimeout(r, 61_000));
  else await new Promise((r) => setTimeout(r, 1_500));
}

const day = (ms: number) => isoZ(ms).slice(0, 10);

/** ERA5 hourly cloud for ±window days around the slot start in each of the previous `yearsBack` years. */
async function skyClimatology(store: RawStore, points: Point[], referenceNow: string) {
  const g = makeGrid(referenceNow, SLOTS);
  const year = new Date(g.slotStart).getUTCFullYear();
  for (let y = year - SKY_CLIM.yearsBack; y < year; y++) {
    const from = g.slotStart + analogShiftMs(g.slotStart, y, -SKY_CLIM.window);
    const to = g.slotStart + analogShiftMs(g.slotStart, y, SKY_CLIM.window) + SLOTS * SLOT_MS;
    await om(store, `om-clim-era5-${y}`, OPEN_METEO.archive, points, {
      hourly: 'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high',
      models: 'era5',
      start_date: day(from),
      end_date: day(to),
    });
  }
}

async function captureRecorded() {
  const now = Date.now();
  const stamp = `${isoZ(now).slice(0, 16).replace(/[-:]/g, '')}Z`;
  const store = new RawStore(join(ROOT, 'data/raw', `recorded-${stamp}`));
  const points = loadPoints();
  store.save('points', { url: 'data/sites/seed-sites.json', requestBody: null, status: 200, retrievedAt: isoZ(now), headers: {}, body: JSON.stringify(points) });

  await get(store, 'swpc-kp-forecast', SWPC.kpForecast);
  await get(store, 'swpc-3day', SWPC.threeDayForecast, 'txt');
  await get(store, 'swpc-kp-observed', SWPC.kpObserved);
  await get(store, 'swpc-alerts', SWPC.alerts);
  await get(store, 'gfz-kp-ensemble', GFZ.kpEnsemble);
  await get(store, 'gfz-hp30-ensemble', GFZ.hp30Ensemble);
  await get(store, 'gfz-hp30-recent', GFZ.index('Hp30', isoZ(now - 30 * HOUR), isoZ(now)));
  await get(store, 'gfz-kp-recent', GFZ.index('Kp', isoZ(now - 3 * DAY), isoZ(now)));
  for (const ds of ['cmc_gem_hrdps', 'cmc_gem_gdps', 'ncep_hrrr_conus', 'ncep_gfs013', 'ecmwf_ifs025_ensemble']) {
    await get(store, `om-meta-${ds}`, OPEN_METEO.meta(ds));
  }
  await om(store, 'om-forecast', OPEN_METEO.forecast, points, { hourly: SKY_VARS.join(','), models: 'gem_seamless,gfs_seamless', forecast_days: '3' });
  await om(store, 'om-ensemble', OPEN_METEO.ensemble, points, { hourly: 'cloud_cover', models: 'ecmwf_ifs025', forecast_days: '3' });
  await skyClimatology(store, points, isoZ(now));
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
  await om(store, 'om-ecmwf-run', OPEN_METEO.singleRuns, points, { hourly: SKY_VARS.join(','), models: 'ecmwf_ifs', run, forecast_hours: String(hours) });
  const range = { start_date: day(g.slotStart), end_date: day(end) };
  await om(store, 'om-previous-runs', OPEN_METEO.previousRuns, points, {
    hourly: 'cloud_cover_previous_day1,cloud_cover_previous_day2',
    models: 'gem_seamless,gfs_seamless',
    ...range,
  });
  await om(store, 'om-era5', OPEN_METEO.archive, points, { hourly: 'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high', models: 'era5', ...range });
  await skyClimatology(store, points, def.referenceNow);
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
