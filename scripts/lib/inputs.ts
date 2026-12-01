// Node-side inputs every build needs: the seed-site catalog and GFZ definitive Kp (activity climatology).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kpHistoryFromRaw, type KpHistory, type SeedSite, type SiteCatalog } from '../../packages/bundle/src/index.ts';
import { RawStore } from './raw-store.ts';

export const ROOT = join(import.meta.dirname, '../..');
export const RAW = join(ROOT, 'data/raw');

/** data/sites/seed-sites.json plus the Overpass capture it was selected from. */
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
