// Parses data/sites/forecast-sites.json with the bundle's zod schema (every site must be a valid seed-file entry).
// Usage (repo root): npx tsx pipelines/destinations/validate-sites.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { seedSiteSchema } from '../../packages/bundle/src/schema.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const fileSchema = z.object({
  schema: z.literal(1),
  siteSetVersion: z.string().min(1),
  generatedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
  sources: z.array(z.object({ name: z.string().min(1) }).passthrough()).min(1),
  licence: z.string().min(1),
  sites: z.array(seedSiteSchema.extend({ flags: z.array(z.string()).min(1) })),
});

const doc = fileSchema.parse(JSON.parse(readFileSync(join(ROOT, 'data/sites/forecast-sites.json'), 'utf8')));
const ids = new Set(doc.sites.map((s) => s.id));
if (ids.size !== doc.sites.length) throw new Error('duplicate site id');
const missingMlat = doc.sites.filter((s) => s.mlat === null || s.mltOffsetH === null || s.mltOffsetH === undefined);
if (missingMlat.length) throw new Error(`sites without mlat/mltOffsetH: ${missingMlat.map((s) => s.id).join(', ')}`);
const flags = new Map<string, number>();
for (const s of doc.sites) for (const f of s.flags) flags.set(f, (flags.get(f) ?? 0) + 1);
console.log(`${doc.sites.length} sites valid (${doc.siteSetVersion}); flags ${JSON.stringify(Object.fromEntries(flags))}`);
