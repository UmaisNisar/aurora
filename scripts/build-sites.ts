// Seed sites: hand-picked OSM objects (data/sites/site-picks.json) → data/sites/seed-sites.json.
// Re-fetches every object from Overpass (development only, never at runtime), saves the raw response,
// and enforces the safety excludes of docs/research/maps-routing-destinations.md §6.
// Usage: npx tsx scripts/build-sites.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { fetchRaw } from '../packages/providers/src/index.ts';
import { seedSiteSchema, type SeedSite } from './lib/bundle-schema.ts';
import { RawStore } from './lib/raw-store.ts';

const ROOT = join(import.meta.dirname, '..');
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

const pickSchema = z.object({
  id: z.string().regex(/^on-\d{4}$/),
  osm: z.string().regex(/^(node|way|relation)\/\d+$/),
  name: z.string().min(1),
  openWaterNorth: z.boolean(),
  access: seedSiteSchema.shape.access,
});

const osmSchema = z.object({
  elements: z.array(z.object({
    type: z.string(),
    id: z.number(),
    lat: z.number().optional(),
    lon: z.number().optional(),
    center: z.object({ lat: z.number(), lon: z.number() }).optional(),
    tags: z.record(z.string(), z.string()).default({}),
  })),
});

const STOP_TAGS: [string, RegExp][] = [
  ['amenity', /^parking$/],
  ['tourism', /^(viewpoint|picnic_site)$/],
  ['natural', /^beach$/],
  ['leisure', /^(slipway|beach_resort|picnic_table)$/],
  ['highway', /^rest_area$/],
];
const BLOCKED_ACCESS = /^(private|no|customers|delivery|agricultural|forestry|military)$/;

/** §6 rules 1–3 on the mapped tags. Returns the reason a site must be excluded, or null. */
export function excludeReason(tags: Record<string, string>): string | null {
  if (!STOP_TAGS.some(([k, re]) => re.test(tags[k] ?? ''))) return 'not a parking area, viewpoint, beach, boat launch, picnic site or rest area';
  if (/^(street_side|lane|on_street)$/.test(tags['parking'] ?? '')) return `parking=${tags['parking']}`;
  if (BLOCKED_ACCESS.test(tags['access'] ?? '')) return `access=${tags['access']}`;
  if (tags['landuse'] === 'military' || tags['military']) return 'military';
  return null;
}

async function main() {
  const picks = z.array(pickSchema).parse(JSON.parse(readFileSync(join(ROOT, 'data/sites/site-picks.json'), 'utf8')));
  const ids = { node: [] as string[], way: [] as string[], relation: [] as string[] };
  for (const p of picks) {
    const [type, id] = p.osm.split('/') as ['node' | 'way' | 'relation', string];
    ids[type].push(id);
  }
  const q = `[out:json][timeout:90];(${(['node', 'way', 'relation'] as const).filter((t) => ids[t].length).map((t) => `${t}(id:${ids[t].join(',')});`).join('')});out center tags;`;
  let raw = null;
  for (const url of OVERPASS) {
    raw = await fetchRaw(url, { form: { data: q }, timeoutMs: 180_000 });
    if (raw.status === 200) break;
    console.log(`Overpass ${url}: HTTP ${raw.status}`);
  }
  if (!raw || raw.status !== 200) throw new Error('Overpass unavailable');
  new RawStore(join(ROOT, 'data/raw/osm-sites')).save('overpass-sites', raw);
  const els = new Map(osmSchema.parse(JSON.parse(raw.body)).elements.map((e) => [`${e.type}/${e.id}`, e]));

  const sites: SeedSite[] = [];
  for (const p of picks) {
    const e = els.get(p.osm);
    if (!e) throw new Error(`${p.id}: ${p.osm} not found in OSM`);
    const why = excludeReason(e.tags);
    if (why) throw new Error(`${p.id} ${p.name}: excluded (${why})`);
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    if (lat === undefined || lon === undefined) throw new Error(`${p.id}: no coordinates`);
    const permit = e.tags['access'] === 'permit';
    // Any mapped opening_hours other than exactly "24/7" may mean closed at night (no parser; same rule as
    // pipelines/destinations/rules.py hours_may_close).
    const hours = (e.tags['opening_hours'] ?? '').trim();
    const closed = hours !== '' && hours !== '24/7';
    // OSM tags only raise caution: they never replace a status set from an official source.
    const handSet = p.access.status === 'verified-night-access' || p.access.status === 'posted-hours-closed-at-night';
    const access = closed && !handSet ? { ...p.access, status: 'posted-hours-closed-at-night' as const }
      : permit && !handSet && p.access.status !== 'permit-required' ? { ...p.access, status: 'permit-required' as const }
      : p.access;
    sites.push(seedSiteSchema.parse({
      id: p.id,
      name: p.name,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      mlat: null,
      horizonDeg: p.openWaterNorth ? 3 : 5,
      openWaterNorth: p.openWaterNorth,
      bortleEst: null,
      access,
      sourceUrl: `https://www.openstreetmap.org/${p.osm}`,
      flags: ['seed-list'],
    }));
  }
  const out = { generatedAt: raw.retrievedAt, source: 'OpenStreetMap via Overpass (ODbL 1.0)', overpassQueryUrl: raw.url, sites };
  writeFileSync(join(ROOT, 'data/sites/seed-sites.json'), `${JSON.stringify(out, null, 1)}\n`);
  console.log(`${sites.length} sites written`);
}

if (process.argv[1]?.endsWith('build-sites.ts')) await main();
