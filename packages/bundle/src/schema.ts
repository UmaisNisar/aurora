import { z } from 'zod';
import type { Bundle, Site } from '../../core/src/types/index.ts';

// A zod mirror of the Bundle contract in packages/core/src/types. The type checks at the bottom fail to
// compile if the two drift apart, so the contract stays the single source of truth.

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'ISO-8601 UTC without fraction');
const pct = z.number().min(0).max(100).nullable();
const origin = z.enum(['live', 'recorded', 'archived-forecast', 'observed', 'reconstructed', 'derived']);
const component = z.enum(['activity', 'sky', 'nowcast', 'watch', 'site', 'climatology', 'magnetic', 'bundle']);

export const provenanceSchema = z.object({
  id: z.string().min(1),
  component,
  provider: z.string().min(1),
  product: z.string().min(1),
  url: z.string(),
  origin,
  retrievedAt: iso.nullable(),
  issuedAt: iso.nullable(),
  issuedAtBasis: z.enum(['stated', 'published-header']).optional(),
  validFrom: iso.nullable(),
  validTo: iso.nullable(),
  model: z.string().optional(),
  licence: z.string().min(1),
  note: z.string().optional(),
});

const accessSchema = z.object({
  status: z.enum(['verified-night-access', 'public-parking-hours-unknown', 'check-park-rules', 'posted-hours-closed-at-night', 'permit-required', 'unknown']),
  note: z.string().min(1),
  sourceUrl: z.string().nullable(),
  checkedAt: iso.nullable(),
  parking: z.enum(['mapped', 'unknown']),
  walkInMeters: z.number().nullable(),
  winterCaveat: z.boolean(),
}).refine((a) => a.status !== 'verified-night-access' || (a.sourceUrl !== null && a.checkedAt !== null), {
  message: 'verified-night-access needs sourceUrl and checkedAt',
});

const skyScenarioSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['deterministic', 'ensemble', 'climatology', 'observed']),
  model: z.string().min(1),
  total: z.array(pct),
  low: z.array(pct).nullable(),
  mid: z.array(pct).nullable(),
  high: z.array(pct).nullable(),
  visibilityM: z.array(z.number().min(0).nullable()).nullable(),
  provenanceId: z.string().min(1),
});

export const siteSchema = z.object({
  id: z.string().regex(/^on-\d{4}$/),
  name: z.string().min(1),
  lat: z.number().min(41).max(57),
  lon: z.number().min(-96).max(-74),
  mlat: z.number().nullable(),
  horizonDeg: z.number(),
  openWaterNorth: z.boolean(),
  mltOffsetH: z.number().min(-3).max(3).nullable().optional(),
  bortleEst: z.number().min(1).max(9).nullable(),
  access: accessSchema,
  sourceUrl: z.string().url(),
  sky: z.object({ scenarios: z.array(skyScenarioSchema) }),
  weather: z.object({
    temperatureC: z.array(z.number().min(-90).max(60).nullable()),
    windKmh: z.array(z.number().min(0).nullable()),
    provenanceId: z.string().min(1),
  }).optional(),
  flags: z.array(z.string()),
});

/** Seed-file entry: a Site without per-bundle sky or weather, plus mlat per bundle date from the AACGM pipeline. */
export const seedSiteSchema = siteSchema.omit({ sky: true, weather: true }).extend({
  mlatByDate: z.record(z.string(), z.number()).optional(),
});
export type SeedSite = z.infer<typeof seedSiteSchema>;

const kp = z.number().min(0).max(9).nullable();

export const bundleSchema = z.object({
  schema: z.literal(1),
  bundleId: z.string().min(1),
  mode: z.enum(['live', 'recorded', 'replay']),
  label: z.string().min(1),
  disclosure: z.array(z.string().min(1)).min(1),
  region: z.string().min(1),
  issuedAt: iso,
  referenceNow: iso,
  methodVersion: z.string().min(1),
  slotStart: iso,
  slotMinutes: z.literal(30),
  slots: z.number().int().positive(),
  blockStart: iso,
  blocks: z.number().int().positive(),
  activity: z.object({
    scenarios: z.array(z.object({
      id: z.string().min(1),
      kind: z.enum(['forecast', 'climatology', 'persistence', 'observed']),
      source: z.string().min(1),
      kp3h: z.array(kp),
      provenanceId: z.string().min(1),
    })),
    observedRecent: z.array(z.object({ time: iso, kp: z.number().min(0), index: z.enum(['Kp', 'Hp30']), provenanceId: z.string().min(1) })),
  }),
  watches: z.array(z.object({
    id: z.string().min(1),
    issuedAt: iso,
    text: z.string().min(1),
    maxG: z.number().int().min(1).max(5).nullable(),
    validFrom: iso.nullable(),
    validTo: iso.nullable(),
    provenanceId: z.string().min(1),
  })),
  sites: z.array(siteSchema),
  provenance: z.array(provenanceSchema),
  attribution: z.array(z.string().min(1)).min(1),
}).superRefine((b, ctx) => {
  const ids = new Set(b.provenance.map((p) => p.id));
  if (ids.size !== b.provenance.length) ctx.addIssue({ code: 'custom', message: 'duplicate provenance id' });
  const refs = [
    ...b.activity.scenarios.map((s) => s.provenanceId),
    ...b.activity.observedRecent.map((o) => o.provenanceId),
    ...b.watches.map((w) => w.provenanceId),
    ...b.sites.flatMap((s) => s.sky.scenarios.map((x) => x.provenanceId)),
    ...b.sites.flatMap((s) => (s.weather ? [s.weather.provenanceId] : [])),
  ];
  for (const r of new Set(refs)) if (!ids.has(r)) ctx.addIssue({ code: 'custom', message: `unknown provenanceId ${r}` });
  for (const s of b.activity.scenarios) if (s.kp3h.length !== b.blocks) ctx.addIssue({ code: 'custom', message: `scenario ${s.id}: ${s.kp3h.length} blocks, expected ${b.blocks}` });
  for (const site of b.sites) {
    for (const sc of site.sky.scenarios) {
      for (const arr of [sc.total, sc.low, sc.mid, sc.high, sc.visibilityM]) {
        if (arr && arr.length !== b.slots) ctx.addIssue({ code: 'custom', message: `${site.id}/${sc.id}: ${arr.length} slots, expected ${b.slots}` });
      }
    }
    for (const arr of site.weather ? [site.weather.temperatureC, site.weather.windKmh] : []) {
      if (arr.length !== b.slots) ctx.addIssue({ code: 'custom', message: `${site.id}/weather: ${arr.length} slots, expected ${b.slots}` });
    }
  }
  if (b.activity.observedRecent.some((o) => o.time > b.referenceNow)) ctx.addIssue({ code: 'custom', message: 'observedRecent holds a time after referenceNow' });
});

// ─── Drift checks (compile-time) ─────────────────────────────────────────────────────────────
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Parsed = z.infer<typeof bundleSchema>;
const _bundleMatches: Equal<Parsed, Bundle> = true;
const _siteMatches: Equal<z.infer<typeof siteSchema>, Site> = true;
export const _driftChecks = [_bundleMatches, _siteMatches];
