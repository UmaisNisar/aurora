// Node-side inputs every build needs: the site catalogs and GFZ definitive Kp (activity climatology).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kpHistoryFromRaw, seedSiteSchema, shardCount, type CatalogSource, type KpHistory, type SeedSite, type SiteCatalog } from '../../packages/bundle/src/index.ts';
import { RawStore } from './raw-store.ts';

export const ROOT = join(import.meta.dirname, '../..');
export const RAW = join(ROOT, 'data/raw');

/**
 * The frozen 31-site seed catalog (data/sites/seed-sites.json) plus the Overpass capture it was selected from.
 * Recorded and replay bundles use it: their raw captures cover only these points.
 */
export function loadCatalog(): SiteCatalog {
  const seed = JSON.parse(readFileSync(join(ROOT, 'data/sites/seed-sites.json'), 'utf8')) as { generatedAt: string; sites: SeedSite[] };
  const osm = new RawStore(join(RAW, 'osm-sites')).entries[0];
  return { generatedAt: seed.generatedAt, osm: osm ? { url: osm.url, retrievedAt: osm.retrievedAt } : null, sites: seed.sites };
}

/** GFZ definitive Kp 1990–capture, from data/raw/gfz-kp-definitive (3.6 MB; Node only). */
export function loadKpHistory(): KpHistory {
  const raw = new RawStore(join(RAW, 'gfz-kp-definitive')).load('gfz-kp-def-1990-now');
  const h = raw ? kpHistoryFromRaw(raw) : null;
  if (!h) throw new Error('GFZ definitive Kp not captured: run capture.ts clim-kp');
  return h;
}

/**
 * The live catalog the Worker and the phone use (data/sites/forecast-sites.json, written by pipelines/destinations),
 * checked here because `npm run bundles` copies it to the phone's sites.json: every site valid, ids unique, and no
 * more sites than the cron schedule has point shards for. `file` is for tests.
 */
export function loadLiveCatalog(file = join(ROOT, 'data/sites/forecast-sites.json')): SiteCatalog {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { siteSetVersion?: unknown; generatedAt?: unknown; sources?: unknown; sites?: unknown };
  const where = file.replace(ROOT, '.');
  if (typeof raw.siteSetVersion !== 'string' || !raw.siteSetVersion || typeof raw.generatedAt !== 'string' || !Array.isArray(raw.sites)) {
    throw new Error(`${where}: needs siteSetVersion, generatedAt and sites`);
  }
  const sites = raw.sites.map((s, i) => {
    const r = seedSiteSchema.safeParse(s);
    if (!r.success) throw new Error(`${where}: site ${i} is invalid: ${r.error.issues[0]?.message ?? 'schema'}`);
    return r.data;
  });
  if (new Set(sites.map((s) => s.id)).size !== sites.length) throw new Error(`${where}: duplicate site ids`);
  if (!sites.length) throw new Error(`${where}: no sites`);
  shardCount(sites.length); // throws past the scheduled shards
  return { generatedAt: raw.generatedAt, siteSetVersion: raw.siteSetVersion, osm: null, sources: catalogSources(raw.sources, where), sites };
}

const ISO_S = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** The catalog's input datasets, as the phone's site provenance cites them. An OSM source is required. */
function catalogSources(v: unknown, where: string): CatalogSource[] {
  const ok = (s: unknown): s is CatalogSource => {
    const o = s as Record<string, unknown> | null;
    return typeof o === 'object' && o !== null && ['name', 'title', 'url', 'licence'].every((k) => typeof o[k] === 'string' && o[k] !== '') &&
      typeof o.retrievedAt === 'string' && ISO_S.test(o.retrievedAt) && (o.dataTimestamp === undefined || (typeof o.dataTimestamp === 'string' && ISO_S.test(o.dataTimestamp)));
  };
  if (!Array.isArray(v) || !v.every(ok)) throw new Error(`${where}: sources need name, title, url, licence and an ISO retrievedAt`);
  if (!v.some((s) => s.name === 'osm')) throw new Error(`${where}: sources must include the OpenStreetMap extract (name "osm")`);
  return v.map(({ name, title, url, retrievedAt, licence, dataTimestamp }) => ({ name, title, url, retrievedAt, licence, ...(dataTimestamp ? { dataTimestamp } : {}) }));
}
