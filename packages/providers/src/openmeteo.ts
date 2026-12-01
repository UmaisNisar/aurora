import { z } from 'zod';
import { fetchRaw } from './http.ts';
import { LICENCE, baseProvenance, readJson, toUtcIso, zodReason, type ProviderResult, type RawResponse } from './result.ts';

/** Every endpoint takes the Forecast API's parameters; these hosts differ in what they hold. */
export const OPEN_METEO = {
  forecast: 'https://api.open-meteo.com/v1/forecast',
  ensemble: 'https://ensemble-api.open-meteo.com/v1/ensemble',
  /** ERA5 reanalysis: what happened, not a forecast. */
  archive: 'https://archive-api.open-meteo.com/v1/archive',
  /** `<var>_previous_dayN` = value predicted N×24 h before the valid time. Total cloud only for GEM/GFS. */
  previousRuns: 'https://previous-runs-api.open-meteo.com/v1/forecast',
  /** One complete run by `run=` (init time). ECMWF IFS from March 2024; other models from April 2026. */
  singleRuns: 'https://single-runs-api.open-meteo.com/v1/forecast',
  meta: (dataset: string) => `https://api.open-meteo.com/data/${dataset}/static/meta.json`,
} as const;

export const SKY_VARS = ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'visibility'] as const;

const seriesSchema = z.array(z.number().nullable());
const locationSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number().optional(),
  utc_offset_seconds: z.literal(0, { message: 'request must use timezone=GMT' }),
  hourly: z.object({ time: z.array(z.string()) }).catchall(z.union([seriesSchema, z.array(z.string())])),
});

export interface OmLocation {
  latitude: number; // grid cell actually used
  longitude: number;
  elevation: number | null;
  times: string[]; // hourly, ISO UTC
  series: Record<string, (number | null)[]>;
}

/** Forecast / ensemble / archive / previous-runs / single-runs: one object, or an array for multi-location. */
export function parseOpenMeteo(raw: RawResponse, product: string): ProviderResult<OmLocation[]> {
  const provenance = baseProvenance(raw, 'Open-Meteo', product, LICENCE.openMeteo);
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: withProviderReason(raw, j.reason), provenance };
  const parsed = z.array(locationSchema).safeParse(Array.isArray(j.json) ? j.json : [j.json]);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const value = parsed.data.map((loc) => {
    const series: Record<string, (number | null)[]> = {};
    for (const [k, v] of Object.entries(loc.hourly)) if (k !== 'time') series[k] = v as (number | null)[];
    return { latitude: loc.latitude, longitude: loc.longitude, elevation: loc.elevation ?? null, times: loc.hourly.time.map(toUtcIso), series };
  });
  if (value.some((l) => Object.values(l.series).some((s) => s.length !== l.times.length))) {
    return { ok: false, reason: 'a series is not aligned with hourly.time', provenance };
  }
  const first = value[0];
  return { ok: true, value, provenance: { ...provenance, validFrom: first?.times[0] ?? null, validTo: first?.times.at(-1) ?? null } };
}

/** Open-Meteo errors carry `{"error":true,"reason":"..."}`; keep the provider's reason. */
function withProviderReason(raw: RawResponse, fallback: string): string {
  try {
    const reason = (JSON.parse(raw.body) as { reason?: unknown }).reason;
    return typeof reason === 'string' ? `${fallback}: ${reason}` : fallback;
  } catch {
    return fallback;
  }
}

const metaSchema = z.object({
  last_run_initialisation_time: z.number(),
  last_run_availability_time: z.number(),
  update_interval_seconds: z.number().optional(),
});

export interface OmRunMeta {
  dataset: string;
  initialisedAt: string;
  availableAt: string;
}

/** Model run metadata (`/data/{dataset}/static/meta.json`): when the latest run was initialised and published. */
export function parseOpenMeteoMeta(raw: RawResponse, dataset: string): ProviderResult<OmRunMeta> {
  const provenance = baseProvenance(raw, 'Open-Meteo', `${dataset} meta.json`, LICENCE.openMeteo);
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: j.reason, provenance };
  const parsed = metaSchema.safeParse(j.json);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
  return {
    ok: true,
    value: { dataset, initialisedAt: iso(parsed.data.last_run_initialisation_time), availableAt: iso(parsed.data.last_run_availability_time) },
    provenance,
  };
}

/** Form body for a multi-location POST. Open-Meteo bills every location, so callers keep batches ≤ 100. */
export function omForm(points: readonly { lat: number; lon: number }[], params: Record<string, string>): Record<string, string> {
  return {
    latitude: points.map((p) => p.lat.toFixed(4)).join(','),
    longitude: points.map((p) => p.lon.toFixed(4)).join(','),
    timezone: 'GMT',
    ...params,
  };
}

export async function fetchOpenMeteo(endpoint: string, points: { lat: number; lon: number }[], params: Record<string, string>, product: string) {
  if (points.length === 0 || points.length > 100) throw new Error('Open-Meteo batches must hold 1–100 locations');
  return parseOpenMeteo(await fetchRaw(endpoint, { form: omForm(points, params) }), product);
}
