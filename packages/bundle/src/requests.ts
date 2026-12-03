// Every live request in one place: the Worker, `npm run bundle:live` and `scripts/capture.ts` all call
// sectionRequests, so URLs and Open-Meteo parameters cannot drift from what the builder reads.
import { GFZ, OPEN_METEO, SKY_VARS, SWPC, omForm } from '../../providers/src/index.ts';
import { SKY_CLIM, SLOTS } from './config.ts';
import { HOUR, SLOT_MS, analogShiftMs, isoZ, makeGrid } from './grid.ts';
import { sectionInfo, shardPoints, type RequestSpec, type SectionId } from './snapshot.ts';

export interface Point {
  id: string;
  lat: number;
  lon: number;
}

/** The coordinates weather is requested for, in site order (Open-Meteo batches are matched to sites by order). */
export function pointsFor(sites: readonly Point[]): Point[] {
  return sites.map(({ id, lat, lon }) => ({ id, lat, lon }));
}

/** Run-metadata datasets the builder reads (GEM: HRDPS; GFS: HRRR + GFS 0.13°; ECMWF ensemble). */
export const OM_META_DATASETS = ['cmc_gem_hrdps', 'ncep_hrrr_conus', 'ncep_gfs013', 'ecmwf_ifs025_ensemble'] as const;
const ENSEMBLE_DATASET = 'ecmwf_ifs025_ensemble';

/**
 * Open-Meteo weighted cost per location, from the `x-ratelimit-cost` headers of the 31-point recorded
 * capture (data/raw/recorded-20261130T0300Z/manifest.json): forecast 31.0, ensemble 158.1, ERA5 31.0 per
 * year. Open-Meteo bills every location in a batch, so cost scales with the point count. It also bills hourly
 * series = variables × models (10 series = weight 1): the forecast's 5 sky variables plus temperature and wind for
 * trip conditions, for 2 models, are 14 series, measured at 1.4 per location (2026-12-03).
 */
export const OM_COST_PER_POINT = { forecast: 1.4, ensemble: 158.1 / 31, era5Year: 1 } as const;
/** Trip conditions (expedition: temperature, wind chill), fetched with the sky variables. */
export const TRIP_VARS = ['temperature_2m', 'wind_speed_10m'] as const;
const cost = (perPoint: number, points: readonly Point[]) => Math.round(perPoint * points.length * 10) / 10;

const ERA5_VARS = 'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high';

/** The ERA5 years sky climatology reads for this reference time (methodology §6). */
export function climYears(nowIso: string): number[] {
  const year = new Date(makeGrid(nowIso, SLOTS).slotStart).getUTCFullYear();
  return Array.from({ length: SKY_CLIM.yearsBack }, (_, i) => year - SKY_CLIM.yearsBack + i);
}

/** The requests one fetch run of `section` makes, for its shard of `points` (the whole catalog, in order). Only keys the builder reads. */
export function sectionRequests(section: SectionId, nowIso: string, allPoints: readonly Point[]): RequestSpec[] {
  const now = Date.parse(nowIso);
  if (Number.isNaN(now)) throw new Error(`sectionRequests: bad time ${nowIso}`);
  const { kind, shard, year } = sectionInfo(section);
  const points = shardPoints(allPoints, shard);
  if (kind !== 'space' && (points.length === 0 || points.length > 100)) throw new Error(`${section}: Open-Meteo batches must hold 1–100 locations`);
  const get = (key: string, url: string): RequestSpec => ({ key, url, estimatedCost: 0 });
  switch (kind) {
    case 'space':
      return [
        get('swpc-kp-forecast', SWPC.kpForecast),
        get('swpc-3day', SWPC.threeDayForecast),
        get('swpc-alerts', SWPC.alerts),
        get('gfz-kp-ensemble', GFZ.kpEnsemble),
        get('gfz-hp30-recent', GFZ.index('Hp30', isoZ(now - 30 * HOUR), isoZ(now))),
      ];
    case 'sky':
      return [
        ...OM_META_DATASETS.filter((ds) => ds !== ENSEMBLE_DATASET).map((ds) => get(`om-meta-${ds}`, OPEN_METEO.meta(ds))),
        {
          key: 'om-forecast', url: OPEN_METEO.forecast, estimatedCost: cost(OM_COST_PER_POINT.forecast, points),
          form: omForm(points, { hourly: [...SKY_VARS, ...TRIP_VARS].join(','), models: 'gem_seamless,gfs_seamless', forecast_days: '3' }),
        },
      ];
    case 'ens':
      return [
        get(`om-meta-${ENSEMBLE_DATASET}`, OPEN_METEO.meta(ENSEMBLE_DATASET)),
        {
          key: 'om-ensemble', url: OPEN_METEO.ensemble, estimatedCost: cost(OM_COST_PER_POINT.ensemble, points),
          form: omForm(points, { hourly: 'cloud_cover', models: 'ecmwf_ifs025', forecast_days: '3' }),
        },
      ];
    case 'clim': {
      // One ERA5 year each, oldest first.
      const r = climRequests(nowIso, points)[year];
      if (!r) throw new Error(`sectionRequests: no ERA5 year for ${section}`);
      return [r];
    }
  }
}

/** Every ERA5 year's request (oldest first): ERA5 hourly cloud for ±window days around the slot start in each earlier year. */
export function climRequests(nowIso: string, points: readonly Point[]): RequestSpec[] {
  const g = makeGrid(nowIso, SLOTS);
  const day = (ms: number) => isoZ(ms).slice(0, 10);
  return climYears(nowIso).map((y) => ({
    key: `om-clim-era5-${y}`, url: OPEN_METEO.archive, estimatedCost: cost(OM_COST_PER_POINT.era5Year, points),
    form: omForm(points, {
      hourly: ERA5_VARS, models: 'era5',
      start_date: day(g.slotStart + analogShiftMs(g.slotStart, y, -SKY_CLIM.window)),
      end_date: day(g.slotStart + analogShiftMs(g.slotStart, y, SKY_CLIM.window) + SLOTS * SLOT_MS),
    }),
  }));
}
