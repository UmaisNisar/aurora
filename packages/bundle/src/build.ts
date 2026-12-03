// Raw provider responses → Bundle (validated against the contract mirror). Pure: no Node APIs, so the same
// code builds recorded/replay bundles in Node and the live bundle on the phone.
// Never fills a gap: a value the source did not give is null, and every bundle states what is missing.
import type { ActivityScenario, Bundle, ComponentName, DataOrigin, Provenance, SiteWeather, SkyScenario, Watch } from '../../core/src/types/index.ts';
import {
  isGeomagneticCode, messagePeriods, omForm, parseGfzEnsemble, parseGfzIndex, parseOpenMeteo, parseOpenMeteoMeta, parseSwpcAlerts, parseSwpcAlertsArchive,
  parseSwpcKpForecast, parseSwpcThreeDay, type OmLocation, type RawResponse, type SourceProvenance, type SwpcMessage,
} from '../../providers/src/index.ts';
import { ACT_CLIM, ATTRIBUTION, METHOD_VERSION, MLAT_MAX_DAYS, PREVIOUS_RUN_LAG_H, REGION, SKY_CLIM, SLOTS, type ReplayDef } from './config.ts';
import { BLOCK_MS, DAY, HOUR, SLOT_MS, alignToBlocks, hourlyToSlots, isoZ, makeGrid, previousDayOffsets, sampleAnalogs, toBlocks, type Grid } from './grid.ts';
import { decodeKpHistory, type KpHistory, type KpHistoryFile } from './kp-history.ts';
import { pointsFor, type Point } from './requests.ts';
import { bundleSchema, type SeedSite } from './schema.ts';
import { SHARD_SIZE, sectionIdsFor, sectionInfo, shardCount, shardPoints, type SectionId, type Snapshot } from './snapshot.ts';
import { SnapshotSource, type RawSource } from './source.ts';
import { mergeSwpcKp } from './swpc-kp.ts';

/**
 * The forecast sites a bundle is built for: the frozen seed catalog (data/sites/seed-sites.json) for recorded and
 * replay bundles, the live catalog (data/sites/forecast-sites.json, served as sites.json) for live ones.
 */
export interface SiteCatalog {
  generatedAt: string;
  /** The live catalog's version id; absent for the seed catalog. */
  siteSetVersion?: string;
  /**
   * The live catalog's input datasets (forecast-sites.json `sources`, one of them `osm`). Absent for the seed
   * catalog, whose sites were hand-picked from the Overpass capture in `osm`.
   */
  sources?: CatalogSource[];
  /** The Overpass response the sites were selected from; null if unknown. */
  osm: { url: string; retrievedAt: string } | null;
  sites: SeedSite[];
}

export interface CatalogSource {
  /** `osm`, `cpcad`, `ontario-parks`, `parks-canada`, … */
  name: string;
  title: string;
  url: string;
  retrievedAt: string;
  licence: string;
  /** OSM: the extract's replication timestamp (the data's own "as of" time). */
  dataTimestamp?: string;
}

// ─── Small helpers ───────────────────────────────────────────────────────────────────────────

type Parsed<T> = { ok: true; value: T; provenance: SourceProvenance } | { ok: false; reason: string };

class Ctx {
  provenance: Provenance[] = [];
  disclosure: string[] = [];
  counts = { actClim: 0, skyClim: [] as number[] };
  constructor(readonly src: RawSource, readonly ref: string, readonly g: Grid, readonly points: Point[], readonly kp: KpHistory, readonly catalog: SiteCatalog) {}
  prov(id: string, component: ComponentName, origin: DataOrigin, sp: SourceProvenance, extra: Partial<Provenance> = {}): string {
    this.provenance.push({ ...sp, ...extra, id, component, origin });
    return id;
  }
  /** Parse a saved response; on failure record why in the disclosure and return null. */
  need<T>(key: string, parse: (raw: RawResponse) => Parsed<T>, what: string, src: RawSource = this.src) {
    const raw = src.load(key);
    const r: Parsed<T> = raw ? parse(raw) : { ok: false, reason: src.missingReason?.(key) ?? 'not captured' };
    if (!r.ok) this.disclosure.push(`Missing: ${what} (${r.reason}).`);
    return r.ok ? r : null;
  }
}

const allNull = (a: (number | null)[]) => a.every((v) => v === null);
const orNull = (a: (number | null)[]) => (allNull(a) ? null : a);
const toronto = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso));

/** Points a capture folder saved; Open-Meteo batches are matched to sites by this order, so they must be today's seed sites. */
function capturedPoints(src: RawSource, catalog: SiteCatalog): Point[] {
  const raw = src.load('points');
  if (!raw) throw new Error(`${src.name}: no points.json in the capture; recapture`);
  const pts = JSON.parse(raw.body) as Point[];
  const bad = catalog.sites.filter((s) => { const p = pts.find((x) => x.id === s.id); return !p || p.lat !== s.lat || p.lon !== s.lon; });
  if (bad.length || pts.length !== catalog.sites.length) throw new Error(`${src.name}: captured points differ from seed-sites.json (${bad.map((s) => s.id).join(', ') || 'count'}); recapture`);
  return pts;
}

/**
 * One point shard's Open-Meteo responses: the sites in `points` read their sky only from `src`, so a missing or
 * stale shard affects only its own sites. Shard 1 keeps the unsuffixed provenance ids.
 */
interface Shard {
  src: RawSource;
  points: Point[];
  /** Provenance id suffix: '' for shard 1, '-2', '-3'. */
  suffix: string;
  /** Added to "Missing: …" disclosures when there are several shards. */
  label: string;
}
const wholeCatalog = (ctx: Ctx): Shard => ({ src: ctx.src, points: ctx.points, suffix: '', label: '' });

/** The location in an Open-Meteo batch that belongs to site `id` (batches are saved with their point order). */
function locFor(points: readonly Point[], locs: OmLocation[] | null, id: string): OmLocation | null {
  const i = points.findIndex((p) => p.id === id);
  return i >= 0 && locs ? (locs[i] ?? null) : null;
}
const series = (loc: OmLocation, name: string, model?: string) => loc.series[model ? `${name}_${model}` : name] ?? loc.series[name] ?? loc.times.map(() => null);
const slotsOf = (ctx: Ctx, loc: OmLocation, name: string, model?: string, shift = 0) => hourlyToSlots(loc.times, series(loc, name, model), ctx.g.slotStart, SLOTS, shift);

function layered(ctx: Ctx, id: string, kind: SkyScenario['kind'], model: string, provenanceId: string, loc: OmLocation, suffix?: string): SkyScenario {
  return {
    id, kind, model, provenanceId,
    total: slotsOf(ctx, loc, 'cloud_cover', suffix),
    low: orNull(slotsOf(ctx, loc, 'cloud_cover_low', suffix)),
    mid: orNull(slotsOf(ctx, loc, 'cloud_cover_mid', suffix)),
    high: orNull(slotsOf(ctx, loc, 'cloud_cover_high', suffix)),
    visibilityM: orNull(slotsOf(ctx, loc, 'visibility', suffix)),
  };
}

// ─── Climatology (methodology §5.3 and §6) ───────────────────────────────────────────────────

function activityClimatology(ctx: Ctx, seedId: string): ActivityScenario[] {
  const { g, kp } = ctx;
  const year = new Date(g.blockStart).getUTCFullYear();
  const years = Array.from({ length: ACT_CLIM.yearsBack }, (_, i) => year - ACT_CLIM.yearsBack + i);
  const span = g.blocks * BLOCK_MS;
  const analogs = sampleAnalogs({
    refMs: g.blockStart, years, window: ACT_CLIM.window, n: ACT_CLIM.n, seed: `${seedId}/kp`, spanMs: span,
    complete: (s) => toBlocks(kp.byTime, g.blockStart, g.blocks, s).every((v) => v !== null),
    excludeMs: [[g.blockStart, g.blockStart + span]], // the bundle's own night never enters its climatology
  });
  const pid = ctx.prov('clim-kp', 'climatology', 'observed', kp.provenance, {
    note: `${analogs.length} historical nights from ${years[0]}–${years.at(-1)} (other years only), within ±${ACT_CLIM.window} days of this date, same UTC time of day; GFZ definitive Kp. What happened on those nights, not a forecast for this one.`,
  });
  ctx.counts.actClim = analogs.length;
  return analogs.map((a) => ({
    id: `clim-${isoZ(g.blockStart + a.shiftMs).slice(0, 10)}`, kind: 'climatology', source: 'gfz-definitive',
    kp3h: toBlocks(kp.byTime, g.blockStart, g.blocks, a.shiftMs), provenanceId: pid,
  }));
}

/** ERA5 cloud for the same nights at every site of the shard; returns per-site scenarios. */
function skyClimatology(ctx: Ctx, seedId: string, sh: Shard): Map<string, SkyScenario[]> {
  const { g } = ctx;
  const year = new Date(g.slotStart).getUTCFullYear();
  const years = Array.from({ length: SKY_CLIM.yearsBack }, (_, i) => year - SKY_CLIM.yearsBack + i);
  const merged = new Map<string, OmLocation>(); // site id → all years concatenated
  const sps: SourceProvenance[] = [];
  for (const y of years) {
    const r = ctx.need(`om-clim-era5-${y}`, (raw) => parseOpenMeteo(raw, 'archive (ERA5)'), `ERA5 sky climatology for ${y}${sh.label}`, sh.src);
    if (!r) continue;
    sps.push(r.provenance);
    for (const p of sh.points) {
      const loc = locFor(sh.points, r.value, p.id);
      if (!loc) continue;
      const m = merged.get(p.id) ?? { ...loc, times: [], series: {} };
      m.times.push(...loc.times);
      for (const [k, v] of Object.entries(loc.series)) (m.series[k] ??= []).push(...v);
      merged.set(p.id, m);
    }
  }
  const out = new Map<string, SkyScenario[]>();
  const first = merged.values().next().value;
  const sp = sps[0];
  if (!sp || !first) {
    ctx.counts.skyClim.push(0);
    return out;
  }
  const hasAll = (loc: OmLocation, s: number) => hourlyToSlots(loc.times, loc.series['cloud_cover']!, g.slotStart, SLOTS, s).every((v) => v !== null);
  const analogs = sampleAnalogs({ refMs: g.slotStart, years, window: SKY_CLIM.window, n: SKY_CLIM.n, seed: `${seedId}/sky`, spanMs: SLOTS * SLOT_MS, complete: (s) => [...merged.values()].every((l) => hasAll(l, s)) });
  const span = (k: 'validFrom' | 'validTo' | 'retrievedAt') => sps.map((x) => x[k]).filter((v): v is string => v !== null).sort();
  ctx.counts.skyClim.push(analogs.length);
  const pid = ctx.prov(`clim-sky${sh.suffix}`, 'climatology', 'observed', {
    ...sp, url: 'https://archive-api.open-meteo.com/v1/archive', validFrom: span('validFrom')[0] ?? null, validTo: span('validTo').at(-1) ?? null, retrievedAt: span('retrievedAt').at(-1) ?? null,
  }, {
    model: 'era5',
    note: `${analogs.length} nights sampled from ${sps.length} ERA5 files (${years[0]}–${years.at(-1)}) within ±${SKY_CLIM.window} days, same UTC time, ERA5 reanalysis (0.25°, about 28 km). What the sky did on those nights, not a forecast. ERA5 has no visibility.`,
  });
  for (const [id, loc] of merged) {
    out.set(id, analogs.map((a) => {
      const sl = (k: string) => hourlyToSlots(loc.times, loc.series[k]!, g.slotStart, SLOTS, a.shiftMs);
      return { id: `clim-${isoZ(g.slotStart + a.shiftMs).slice(0, 10)}`, kind: 'climatology', model: 'era5', total: sl('cloud_cover'), low: sl('cloud_cover_low'), mid: sl('cloud_cover_mid'), high: sl('cloud_cover_high'), visibilityM: null, provenanceId: pid };
    }));
  }
  return out;
}

// ─── Shared pieces ───────────────────────────────────────────────────────────────────────────

function watchesFrom(messages: SwpcMessage[], ref: string, pidFor: (m: SwpcMessage) => string): Watch[] {
  const refMs = Date.parse(ref);
  return messages
    .filter((m) => isGeomagneticCode(m.code) && Date.parse(m.issuedAt) <= refMs && Date.parse(m.issuedAt) >= refMs - 3 * DAY)
    .sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))
    // One Watch per validity period: a watch with per-day levels becomes one entry per UTC day (contract has one validFrom/To/maxG).
    .flatMap((m) => messagePeriods(m).map((p) => ({
      id: `${m.code}-${m.issuedAt}${p.key ? `-${p.key}` : ''}`, issuedAt: m.issuedAt, text: m.text, maxG: p.maxG, validFrom: p.validFrom, validTo: p.validTo, provenanceId: pidFor(m),
    })));
}

/** Hp30 intervals that ended at or before referenceNow, last 24 h, most recent last. */
function hp30Recent(ctx: Ctx, key: string, pid: (sp: SourceProvenance) => string) {
  const r = ctx.need(key, (raw) => parseGfzIndex(raw, 'Hp30'), 'recent Hp30 observations');
  if (!r) return [];
  const refMs = Date.parse(ctx.ref);
  const id = pid(r.provenance);
  return r.value
    .filter((v) => Date.parse(v.time) + 30 * 60_000 <= refMs && Date.parse(v.time) >= refMs - DAY)
    .map((v) => ({ time: v.time, kp: v.value, index: 'Hp30' as const, provenanceId: id }));
}

/**
 * The date whose magnetic latitude a bundle uses. Recorded and replay: exactly the bundle date. Live: the
 * computed date nearest to referenceNow within MLAT_MAX_DAYS (the earlier one on a tie), else none.
 */
export function mlatDateFor(sites: readonly SeedSite[], referenceNow: string, nearest: boolean): string | null {
  const date = referenceNow.slice(0, 10);
  if (!nearest) return date;
  const ref = Date.parse(referenceNow);
  const dist = (d: string) => Math.abs(Date.parse(`${d}T00:00:00Z`) - ref);
  const dates = [...new Set(sites.flatMap((s) => Object.keys(s.mlatByDate ?? {})))].filter((d) => dist(d) <= MLAT_MAX_DAYS * DAY).sort();
  return dates.reduce<string | null>((best, d) => (best === null || dist(d) < dist(best) ? d : best), null);
}

function sitesWith(ctx: Ctx, skyFor: (site: SeedSite) => SkyScenario[], nearestMlat = false, weatherFor: (site: SeedSite) => SiteWeather | undefined = () => undefined): Bundle['sites'] {
  const date = ctx.ref.slice(0, 10);
  const { osm, generatedAt, sites } = ctx.catalog;
  const mDate = mlatDateFor(sites, ctx.ref, nearestMlat);
  const away = mDate && mDate !== date ? Math.round(Math.abs(Date.parse(`${mDate}T00:00:00Z`) - Date.parse(ctx.ref)) / DAY) : 0;
  if (ctx.catalog.sources?.length) catalogProvenance(ctx, ctx.catalog.sources);
  else ctx.prov('osm-sites', 'site', 'recorded', {
    provider: 'OpenStreetMap', product: 'Overpass API (seed sites)', url: osm?.url ?? 'https://overpass-api.de/api/interpreter', retrievedAt: osm?.retrievedAt ?? generatedAt,
    issuedAt: null, validFrom: null, validTo: null, licence: 'ODbL 1.0',
  }, { note: 'Hand-picked mapped stopping places; night-access status per site from official pages where found (see each site).' });
  ctx.prov('aacgm', 'magnetic', 'derived', { provider: 'aacgmv2 (Python)', product: 'AACGM-v2 magnetic latitude at 110 km', url: 'https://github.com/aburrell/aacgmv2', retrievedAt: null, issuedAt: null, validFrom: null, validTo: null, licence: 'MIT (software)' }, {
    note: mDate === date ? `Computed for ${date}.`
      : mDate ? `Computed for ${mDate}, the nearest computed date (about ${away} days from ${date}); AACGM latitude drifts about 0.1° a year.`
        : `Not computed within ${MLAT_MAX_DAYS} days of ${date}.`,
  });
  const missingMlat = sites.filter((s) => mDate === null || s.mlatByDate?.[mDate] == null).length;
  if (mDate && mDate !== date) ctx.disclosure.push(`Magnetic latitude: computed for ${mDate}, the nearest computed date to ${date} (about ${away} days away).`);
  if (missingMlat) ctx.disclosure.push(mDate === date
    ? `Magnetic latitude is not computed for ${date} at ${missingMlat} sites; those sites show "Can't tell".`
    : `Magnetic latitude is not computed within ${MLAT_MAX_DAYS} days of ${date} at ${missingMlat} sites; those sites show "Can't tell".`);
  return sites.map(({ mlatByDate, ...s }) => {
    const weather = weatherFor(s);
    return { ...s, mlat: mDate === null ? null : (mlatByDate?.[mDate] ?? null), sky: { scenarios: skyFor(s) }, ...(weather ? { weather } : {}) };
  });
}

/**
 * The live catalog's sources, one record each (OSM keeps the id `osm-sites`). Says which sites were hand-checked (the
 * curated seed list) and which were chosen and labelled by rules, so the sources never claim every site was checked.
 */
function catalogProvenance(ctx: Ctx, sources: readonly CatalogSource[]): void {
  const { sites, siteSetVersion } = ctx.catalog;
  const seed = sites.filter((s) => s.flags.includes('seed-list')).length;
  const rules = sites.length - seed;
  const who = `${seed} of the ${sites.length} sites are the hand-picked seed list, with night-access status checked by hand on official pages where found (see each site's checked date). The other ${rules} were selected by the destination pipeline and labelled by rules from OpenStreetMap tags and protected-area boundaries; nobody has checked them by hand (no checked date).`;
  for (const s of sources) {
    const osm = s.name === 'osm';
    ctx.prov(osm ? 'osm-sites' : `sites-${s.name}`, 'site', 'recorded', {
      provider: osm ? 'OpenStreetMap' : s.title, product: osm ? `${s.title} (forecast sites)` : 'Protected-area boundaries (site access labels)',
      url: s.url, retrievedAt: s.retrievedAt, issuedAt: osm ? (s.dataTimestamp ?? null) : null, validFrom: null, validTo: null, licence: s.licence,
    }, {
      note: osm
        ? `Forecast-site set ${siteSetVersion ?? 'unversioned'}. ${who}${s.dataTimestamp ? ` OpenStreetMap data as of ${s.dataTimestamp}.` : ''}`
        : 'Used to tag sites inside protected areas and set their access labels (for example "check this park\'s night rules"), never to upgrade access.',
    });
  }
}

/**
 * Recorded and replay builds throw on a scenario with no values at all (a pipeline bug). A live build
 * drops it and says so instead: a stale input that no longer covers the window must not stop the app.
 */
function assemble(ctx: Ctx, base: Pick<Bundle, 'bundleId' | 'mode' | 'label' | 'referenceNow'>, activity: Bundle['activity'], watches: Watch[], sites: Bundle['sites'], issuedAt = isoZ(Date.now())): Bundle {
  const emptyAct = activity.scenarios.filter((s) => allNull(s.kp3h));
  const emptySky = sites.flatMap((site) => site.sky.scenarios.filter((s) => allNull(s.total)).map((s) => ({ site: site.id, id: s.id })));
  if (base.mode === 'live') {
    for (const s of emptyAct) ctx.disclosure.push(`Dropped: activity scenario ${s.id} has no values for this window (its source may be too old).`);
    const bySc = new Map<string, number>();
    for (const e of emptySky) bySc.set(e.id, (bySc.get(e.id) ?? 0) + 1);
    for (const [id, n] of bySc) ctx.disclosure.push(`Dropped: sky scenario ${id} has no values for this window at ${n} site(s) (its source may be too old).`);
    activity = { ...activity, scenarios: activity.scenarios.filter((s) => !allNull(s.kp3h)) };
    sites = sites.map((site) => ({ ...site, sky: { scenarios: site.sky.scenarios.filter((s) => !allNull(s.total)) } }));
  } else {
    const empty = [...emptyAct.map((s) => `activity ${s.id}`), ...emptySky.map((e) => `${e.site}/${e.id}`)];
    if (empty.length) throw new Error(`${base.bundleId}: scenarios with no values at all: ${empty.slice(0, 10).join(', ')}`);
  }
  const bundle: Bundle = {
    schema: 1, ...base, disclosure: ctx.disclosure, region: REGION, issuedAt, methodVersion: METHOD_VERSION,
    slotStart: isoZ(ctx.g.slotStart), slotMinutes: 30, slots: SLOTS, blockStart: isoZ(ctx.g.blockStart), blocks: ctx.g.blocks,
    activity, watches, sites, provenance: ctx.provenance, attribution: ATTRIBUTION,
  };
  return bundleSchema.parse(bundle);
}

// ─── Current conditions (recorded capture or live snapshots) ─────────────────────────────────

/** Everything after the opening disclosure line; identical for recorded and live apart from origin and wording. */
function current(ctx: Ctx, origin: 'recorded' | 'live', seedId: string, shards: readonly Shard[]) {
  const { g } = ctx;
  const live = origin === 'live';
  const scenarios: ActivityScenario[] = [];

  const gfz = ctx.need('gfz-kp-ensemble', (raw) => parseGfzEnsemble(raw, 'kp'), 'GFZ Kp ensemble');
  if (gfz) {
    // GFZ updates hourly; off-grid files hold shifted 3-h values, moved to the block each overlaps most.
    const aligned = gfz.value.members.map((m) => alignToBlocks(gfz.value.times.map((time, j) => ({ time, value: m[j] ?? null }))));
    const offsetH = aligned[0]?.offsetH ?? 0;
    const members = aligned.map((a, i) => ({ id: `gfz-${i}`, kp3h: toBlocks(a.byTime, g.blockStart, g.blocks) })).filter((m) => !allNull(m.kp3h));
    const shiftNote = offsetH ? ` Rows start ${offsetH} h off the 3-hour grid (GFZ's interpolated, shifted values); each was assigned to the 3-hour block it overlaps most.` : '';
    const pid = ctx.prov('gfz-kp-ensemble', 'activity', origin, gfz.provenance, { note: `${gfz.provenance.note ?? ''}${shiftNote}`.trim() });
    for (const m of members) scenarios.push({ ...m, kind: 'forecast', source: 'gfz-ensemble', provenanceId: pid });
    ctx.disclosure.push(members.length
      ? `Activity forecast: GFZ Kp ensemble (${members.length} members with values for this window), ${origin}; the file states no issue time, so it is taken from its Last-Modified header (${gfz.provenance.issuedAt ?? 'absent'}).${shiftNote}`
      : `Missing: GFZ Kp ensemble (the ${live ? 'latest' : 'recorded'} file has no values for this window).`);
  }
  const swpc = ctx.need('swpc-kp-forecast', parseSwpcKpForecast, 'SWPC Kp forecast');
  if (swpc) {
    const three = ctx.need('swpc-3day', parseSwpcThreeDay, 'SWPC 3-day forecast text');
    // The text dates the JSON only under mergeSwpcKp's rule (issued no later than the JSON was retrieved, values
    // agree). An older text (e.g. kept after a failed fetch) whose values match still dates the JSON, which errs
    // old; requiring the same fetch run would instead leave the JSON undated, aged from its own (fresh) retrievedAt.
    const merged = mergeSwpcKp(swpc.value, three?.value ?? null, swpc.provenance.retrievedAt);
    const { matches, textUsable, issuedAt } = merged;
    // The JSON sometimes omits the current UTC day; the matching 3-day text (same issue) fills only those blocks.
    const fromJson = toBlocks(merged.fromJson, g.blockStart, g.blocks);
    const fromText = toBlocks(merged.fromText, g.blockStart, g.blocks);
    const kp3h = fromJson.map((v, i) => v ?? fromText[i] ?? null);
    const nText = fromJson.filter((v, i) => v === null && fromText[i] != null).length;
    const nJson = fromJson.filter((v) => v !== null).length;
    const used = kp3h.map((v, i) => (v === null ? null : isoZ(g.blockStart + i * BLOCK_MS))).filter((t): t is string => t !== null);
    if (nText) ctx.prov('swpc-3day-text', 'activity', origin, three!.provenance, { note: `Supplied ${nText} of ${g.blocks} SWPC blocks that noaa-planetary-k-index-forecast.json did not list ${live ? 'when fetched' : 'at capture'}.` });
    const pid = ctx.prov('swpc-kp-forecast', 'activity', origin, { ...swpc.provenance, issuedAt, validFrom: used[0] ?? null, validTo: used.at(-1) ?? null }, {
      ...(issuedAt ? { issuedAtBasis: 'stated' as const } : {}),
      note: matches
        ? `Issue time stated in the companion 3-day-forecast.txt, whose Kp grid matches these predicted values. ${nJson} of ${g.blocks} blocks come from this JSON and ${nText} from 3-day-forecast.txt (provenance swpc-3day-text).`
        : `Issue time not stated by the JSON and could not be matched to the 3-day forecast text${three && !textUsable ? ' (the text was issued after this JSON was retrieved)' : ''}; only predicted blocks are used.`,
    });
    scenarios.push({ id: 'swpc', kind: 'forecast', source: 'swpc-3day', kp3h, provenanceId: pid });
    ctx.disclosure.push(`Activity forecast: SWPC 3-day Kp, ${origin}, issued ${issuedAt ?? 'at a time not stated'}${nText ? `; ${nText} of ${g.blocks} blocks were missing from the JSON and are taken from the same issue of the 3-day forecast text` : ''}.`);
  }
  scenarios.push(...activityClimatology(ctx, seedId));
  const observedRecent = hp30Recent(ctx, 'gfz-hp30-recent', (sp) => ctx.prov('gfz-hp30-recent', 'nowcast', origin, sp));
  const alerts = ctx.need('swpc-alerts', parseSwpcAlerts, 'SWPC alerts');
  const pAlerts = alerts && ctx.prov('swpc-alerts', 'watch', origin, alerts.provenance);
  const watches = alerts && pAlerts ? watchesFrom(alerts.value, ctx.ref, () => pAlerts) : [];

  // Sky: GEM + GFS deterministic, ECMWF ENS, ERA5 climatology, per point shard.
  const skies = shards.map((sh) => skyShard(ctx, origin, seedId, sh));
  const members = skies.find((k) => k.members > 0)?.members ?? 0;
  ctx.disclosure.push(
    `Sky: GEM and GFS deterministic cloud (total, low, mid, high; GEM has no visibility) and the ${members}-member ECMWF ensemble (total cloud only), all ${live ? 'fetched live (each source lists its own retrieval time)' : 'recorded at capture time'}.`,
    `Climatology: ${ctx.counts.actClim} past nights of GFZ definitive Kp and ${skyNights(ctx)} past nights of ERA5 cloud per site, observed history from earlier years used as a baseline, not a forecast.`,
    'Light pollution is not assessed yet (bortleEst is empty for every site).',
  );
  const bySite = new Map(skies.flatMap((k) => [...k.bySite]));
  const weather = new Map(skies.flatMap((k) => [...k.weatherBySite]));
  if (weather.size) ctx.disclosure.push(`Weather: temperature at 2 m and wind at 10 m from the same deterministic forecast (GEM, else GFS) at ${weather.size} of ${ctx.points.length} sites.`);
  const sites = sitesWith(ctx, (site) => bySite.get(site.id) ?? [], live, (site) => weather.get(site.id));
  return { activity: { scenarios, observedRecent }, watches, sites };
}

/** ERA5 nights per site; "30 or 12" when shards differ (one shard's file missing). */
const skyNights = (ctx: Ctx) => [...new Set(ctx.counts.skyClim)].join(' or ') || '0';

/** One shard's sky scenarios per site, read only from that shard's responses. */
function skyShard(ctx: Ctx, origin: 'recorded' | 'live', seedId: string, sh: Shard) {
  const need = <T>(key: string, parse: (raw: RawResponse) => Parsed<T>, what: string) => ctx.need(key, parse, `${what}${sh.label}`, sh.src);
  const meta = (ds: string) => need(`om-meta-${ds}`, (raw) => parseOpenMeteoMeta(raw, ds), `${ds} run metadata`)?.value ?? null;
  // A run initialised after the data was retrieved cannot be the run in that data (metadata fetched later
  // than the data it labels): the issue time is then unknown, and the engine ages the data from retrievedAt.
  const runOf = (dsets: string[], dataRetrievedAt: string | null) => {
    const ms = dsets.map(meta);
    const inits = ms.filter((m) => m !== null).map((m) => m.initialisedAt).sort();
    const newer = dataRetrievedAt !== null && inits.some((t) => Date.parse(t) > Date.parse(dataRetrievedAt));
    const issuedAt = ms.every((m) => m !== null) && !newer ? inits[0]! : null;
    return { issuedAt, ...(issuedAt ? { issuedAtBasis: 'stated' as const } : {}), note: `Run times from Open-Meteo metadata: ${ms.map((m, i) => `${dsets[i]} ${m?.initialisedAt ?? 'unknown'}`).join(', ')}. issuedAt is the older of these (the seamless series blends them).${newer ? ' Run metadata is newer than this data; issue time unknown.' : ''}` };
  };
  const fc = need('om-forecast', (raw) => parseOpenMeteo(raw, 'forecast'), 'GEM/GFS cloud forecast');
  const ens = need('om-ensemble', (raw) => parseOpenMeteo(raw, 'ensemble'), 'ECMWF ensemble cloud');
  // GEM: HRDPS (48 h) covers the whole 36-h window; Open-Meteo's cmc_gem_gdps metadata was stale (May 2026) at capture.
  const pGem = fc && ctx.prov(`om-gem${sh.suffix}`, 'sky', origin, fc.provenance, { model: 'gem_seamless', ...runOf(['cmc_gem_hrdps'], fc.provenance.retrievedAt) });
  const pGfs = fc && ctx.prov(`om-gfs${sh.suffix}`, 'sky', origin, fc.provenance, { model: 'gfs_seamless', ...runOf(['ncep_hrrr_conus', 'ncep_gfs013'], fc.provenance.retrievedAt) });
  const ensRun = runOf(['ecmwf_ifs025_ensemble'], ens?.provenance.retrievedAt ?? null);
  const pEns = ens && ctx.prov(`om-ens${sh.suffix}`, 'sky', origin, ens.provenance, { model: 'ecmwf_ifs025_ensemble', ...ensRun, note: `${ensRun.note} Total cloud only (no layers or visibility).` });
  const clim = skyClimatology(ctx, seedId, sh);
  const bySite = new Map(sh.points.map(({ id }) => {
    const out: SkyScenario[] = [];
    const loc = fc && locFor(sh.points, fc.value, id);
    if (loc && pGem && pGfs) out.push(layered(ctx, 'gem', 'deterministic', 'gem_seamless', pGem, loc, 'gem_seamless'), layered(ctx, 'gfs', 'deterministic', 'gfs_seamless', pGfs, loc, 'gfs_seamless'));
    const el = ens && locFor(sh.points, ens.value, id);
    if (el && pEns) {
      for (const key of Object.keys(el.series).filter((k) => k.startsWith('cloud_cover')).sort()) {
        const member = Number(/member(\d+)/.exec(key)?.[1] ?? 0);
        out.push({ id: `ens-${member}`, kind: 'ensemble', model: 'ecmwf_ifs025_ensemble', total: hourlyToSlots(el.times, el.series[key]!, ctx.g.slotStart, SLOTS), low: null, mid: null, high: null, visibilityM: null, provenanceId: pEns });
      }
    }
    return [id, [...out, ...(clim.get(id) ?? [])]] as [string, SkyScenario[]];
  }));
  const weatherBySite = new Map<string, SiteWeather>();
  for (const { id } of sh.points) {
    const loc = fc && locFor(sh.points, fc.value, id);
    const w = loc && pGem && pGfs ? siteWeather(ctx, loc, [['gem_seamless', pGem], ['gfs_seamless', pGfs]]) : null;
    if (w) weatherBySite.set(id, w);
  }
  const members = ens?.value[0] ? Object.keys(ens.value[0].series).filter((k) => k.startsWith('cloud_cover')).length : 0;
  return { bySite, weatherBySite, members };
}

/**
 * Temperature and wind per slot from the first model (GEM, then GFS) whose response holds either variable, labelled
 * with that model's provenance; null when no model has them (requests made without the variables: replays, recorded
 * captures). Models are never mixed within one site, so each value's provenance is the one named.
 */
function siteWeather(ctx: Ctx, loc: OmLocation, models: readonly [string, string][]): SiteWeather | null {
  for (const [model, provenanceId] of models) {
    const temperatureC = slotsOf(ctx, loc, 'temperature_2m', model);
    const windKmh = slotsOf(ctx, loc, 'wind_speed_10m', model);
    if (allNull(temperatureC) && allNull(windKmh)) continue;
    return { temperatureC, windKmh, provenanceId };
  }
  return null;
}

// ─── Recorded bundle ─────────────────────────────────────────────────────────────────────────

/** `dir` is the capture folder name (recorded-YYYYMMDDTHHMMZ); it names the bundle and seeds its climatology. */
export function buildRecorded(src: RawSource, dir: string, catalog: SiteCatalog, kp: KpHistory): Bundle {
  const ref = src.entries.map((e) => e.retrievedAt).sort().at(-1)!; // capture end: every response predates it
  const ctx = new Ctx(src, ref, makeGrid(ref, SLOTS), capturedPoints(src, catalog), kp, catalog);
  ctx.disclosure.push(`Recorded data: real NOAA SWPC, GFZ and Open-Meteo responses captured at ${ref} (${toronto(ref)}) and replayed unchanged. Nothing here updates; this is not a live forecast.`);
  const c = current(ctx, 'recorded', `recorded-${dir}`, [wholeCatalog(ctx)]);
  return assemble(ctx, { bundleId: `recorded-${dir.replace('recorded-', '')}`, mode: 'recorded', label: `Recorded ${toronto(ref)} — not live`, referenceNow: ref }, c.activity, c.watches, c.sites);
}

// ─── Live bundle ─────────────────────────────────────────────────────────────────────────────

const KIND_NAMES = { space: 'Space weather (NOAA SWPC, GFZ)', sky: 'Cloud forecasts (Open-Meteo)', ens: 'Ensemble cloud forecast (Open-Meteo ECMWF)' } as const;
const sectionName = (id: SectionId) => {
  const { kind, shard, year } = sectionInfo(id);
  return `${kind === 'clim' ? `Sky climatology ${year + 1} of 3 (Open-Meteo ERA5)` : KIND_NAMES[kind]}${shard ? `, part ${shard + 1}` : ''}`;
};
const OM_BATCH_KEY = /^om-(forecast|ensemble|clim-era5-\d{4})$/;

/**
 * Live bundle from the server's raw snapshots, built on the device. Each provenance keeps its entry's own
 * retrievedAt (freshness is the engine's job); a missing or failed key is disclosed, never filled.
 * Open-Meteo sections come in point shards (snapshot.ts): each shard's sites read only that shard's snapshots, so
 * a missing or stale shard leaves only its own sites without sky data or ageing, never filled from another shard.
 * `seedId` fixes the climatology sample; by default it is the night (UTC date 12 h before now), so
 * rebuilds through one evening sample the same past nights.
 * issuedAt is when the data was last refreshed (the newest retrievedAt of the entries used), not the build
 * time, so a rebuild from cached snapshots does not look newly issued. With no usable entry at all it is
 * referenceNow; every input is then disclosed as missing.
 */
export function buildLive(snapshots: readonly Snapshot[], catalog: SiteCatalog, kpHistory: KpHistoryFile, nowIso: string, opts: { seedId?: string } = {}): Bundle {
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) throw new Error(`buildLive: bad time ${nowIso}`);
  const ref = isoZ(nowMs);
  const points = pointsFor(catalog.sites);
  const sections = sectionIdsFor(points.length);
  const used = snapshots.filter((s) => sections.includes(s.section));
  const space = new SnapshotSource(used.filter((s) => s.section === 'space'));
  const n = shardCount(points.length);
  const shards: (Shard & { src: SnapshotSource })[] = Array.from({ length: n }, (_, k) => {
    const pts = shardPoints(points, k);
    const src = new SnapshotSource(used.filter((s) => s.section !== 'space' && sectionInfo(s.section).shard === k));
    // Open-Meteo batches are matched to sites by order: use one only if it was requested for exactly this shard's points.
    const want = omForm(pts, {});
    for (const e of src.entries.filter((x) => OM_BATCH_KEY.test(x.key))) {
      const body = new URLSearchParams(e.requestBody ?? '');
      if (body.get('latitude') !== want.latitude || body.get('longitude') !== want.longitude) src.reject(e.key, 'requested for a different site list than this app has');
    }
    return { src, points: pts, suffix: k ? `-${k + 1}` : '', label: n > 1 ? ` for forecast sites ${k * SHARD_SIZE + 1}–${k * SHARD_SIZE + pts.length}` : '' };
  });
  const sources = [space, ...shards.map((sh) => sh.src)];
  const ctx = new Ctx(space, ref, makeGrid(ref, SLOTS), points, decodeKpHistory(kpHistory), catalog);
  ctx.disclosure.push(`Live data: NOAA SWPC, GFZ and Open-Meteo responses fetched by the Aurora server and built into this forecast at ${ref} (${toronto(ref)}). Each source lists when it was retrieved; nothing missing is filled in.`);
  for (const s of used) {
    const times = s.entries.map((e) => e.retrievedAt).sort();
    ctx.disclosure.push(times.length
      ? `${sectionName(s.section)}: ${times.length} ${times.length === 1 ? 'response' : 'responses'} retrieved ${times[0] === times.at(-1) ? times[0] : `${times[0]} to ${times.at(-1)}`}.`
      : `${sectionName(s.section)}: no responses yet.`);
  }
  for (const id of sections) {
    if (!used.some((s) => s.section === id)) ctx.disclosure.push(`${sectionName(id)}: no snapshot from the server.`);
  }
  for (const src of sources) {
    for (const e of src.entries) {
      const f = src.failure(e.key);
      if (f) ctx.disclosure.push(`The latest fetch of ${e.key}${src === space ? '' : (shards.find((sh) => sh.src === src)?.label ?? '')} failed (${f.reason} at ${f.at}); the older response retrieved at ${e.retrievedAt} is used.`);
    }
  }
  const c = current(ctx, 'live', opts.seedId ?? `live-${isoZ(nowMs - 12 * HOUR).slice(0, 10)}`, shards);
  const stamp = `${ref.slice(0, 16).replace(/[-:]/g, '')}Z`;
  const newest = Math.max(...sources.flatMap((src) => src.entries.filter((e) => src.load(e.key) !== null).map((e) => Date.parse(e.retrievedAt))));
  return assemble(ctx, { bundleId: `live-${stamp}`, mode: 'live', label: `Live, built ${toronto(ref)}`, referenceNow: ref }, c.activity, c.watches, c.sites, Number.isFinite(newest) ? isoZ(newest) : ref);
}

// ─── Replay bundles ──────────────────────────────────────────────────────────────────────────

export function buildReplay(def: ReplayDef, src: RawSource, catalog: SiteCatalog, kp: KpHistory): Bundle {
  const ctx = new Ctx(src, def.referenceNow, makeGrid(def.referenceNow, SLOTS), capturedPoints(src, catalog), kp, catalog);
  const { g } = ctx;
  ctx.disclosure.push(`Replay of a past night, reconstructed from archives. The app is set to ${def.referenceNow} (${toronto(def.referenceNow)}). Why this night: ${def.why}`);

  const scenarios: ActivityScenario[] = [];
  const kp3 = ctx.need('gfz-kp-def', (raw) => parseGfzIndex(raw, 'Kp'), 'GFZ definitive Kp for the night');
  if (kp3) {
    const pid = ctx.prov('gfz-kp-observed', 'activity', 'observed', kp3.provenance, { note: 'What actually happened (GFZ definitive Kp), not a forecast.' });
    scenarios.push({ id: 'observed', kind: 'observed', source: 'gfz-definitive', kp3h: toBlocks(new Map(kp3.value.filter((v) => v.status === 'def').map((v) => [Date.parse(v.time), v.value])), g.blockStart, g.blocks), provenanceId: pid });
  }
  scenarios.push(...activityClimatology(ctx, def.id));
  ctx.disclosure.push(
    'Activity: no archived 3-hour Kp forecast was found for this night. SWPC\'s archive keeps forecast text (daily levels) and alerts but not the 3-day Kp grid, and GFZ\'s forecast archive is not public. The activity shown is therefore what actually happened (GFZ definitive Kp), which no forecaster knew in advance. Treat any chance shown as optimistic hindsight for activity.',
  );
  const observedRecent = hp30Recent(ctx, 'gfz-hp30-def', (sp) => ctx.prov('gfz-hp30-observed', 'nowcast', 'observed', sp));

  const msgs: SwpcMessage[] = [];
  let archSp: SourceProvenance | null = null;
  for (const e of src.entries.filter((x) => x.key.startsWith('swpc-alerts-archive-'))) {
    const r = ctx.need(e.key, parseSwpcAlertsArchive, `SWPC alert archive ${e.key.slice(-6)}`);
    if (r) { msgs.push(...r.value); archSp ??= r.provenance; }
  }
  const isForecast = (m: SwpcMessage) => /^(WATA|WARK|WARSUD)/.test(m.code);
  const watches = archSp ? watchesFrom(msgs, def.referenceNow, (m) => isForecast(m) ? 'swpc-watches-archived' : 'swpc-alerts-archived') : [];
  const isForecastWatch = (w: Watch) => w.provenanceId === 'swpc-watches-archived';
  if (archSp && watches.some(isForecastWatch)) ctx.prov('swpc-watches-archived', 'watch', 'archived-forecast', { ...archSp, product: 'alerts archive (watches, warnings)' }, { note: 'Genuine SWPC watches/warnings issued before the reference time, from the monthly alert archive.' });
  if (archSp && watches.some((w) => !isForecastWatch(w))) ctx.prov('swpc-alerts-archived', 'watch', 'observed', { ...archSp, product: 'alerts archive (K-index alerts)' }, { note: 'SWPC alerts report activity that had already happened when issued.' });
  ctx.disclosure.push(`Watches: ${new Set(watches.map((w) => `${w.issuedAt}/${w.text}`)).size} genuine SWPC geomagnetic messages issued in the 3 days before the reference time, from SWPC's monthly archive, shown verbatim (a watch with day-by-day levels appears once per UTC day).`);

  // Sky: the ECMWF run issued before referenceNow (archived forecast), GEM/GFS stitched from previous runs (reconstructed), ERA5 (observed).
  const run = ctx.need('om-ecmwf-run', (raw) => parseOpenMeteo(raw, 'single run'), 'archived ECMWF IFS run');
  const runInit = run ? `${new URLSearchParams(src.load('om-ecmwf-run')!.requestBody ?? '').get('run')}:00Z` : null;
  const pRun = run && ctx.prov('om-ecmwf-run', 'sky', 'archived-forecast', run.provenance, {
    model: 'ecmwf_ifs', issuedAt: runInit, ...(runInit ? { issuedAtBasis: 'stated' as const } : {}),
    note: `One complete ECMWF IFS HRES run initialised ${runInit} (Open-Meteo Single Runs API). issuedAt is the initialisation time; ECMWF's schedule lists this run's first 90 hours as delivered about 6–7.5 h after it, so before the reference time. Whether a free user could see it at that moment is not verified.`,
  });
  const prev = ctx.need('om-previous-runs', (raw) => parseOpenMeteo(raw, 'previous runs'), 'GEM/GFS previous-run cloud');
  const offsets = previousDayOffsets(def.referenceNow, g.slotStart, SLOTS, PREVIOUS_RUN_LAG_H, 2);
  const prevNote = (m: string) => `${m} total cloud assembled hour by hour from Open-Meteo's Previous Runs API: each hour uses the value forecast 1 day (or 2 days, for later hours) before it, from runs made at least ${PREVIOUS_RUN_LAG_H} h before the reference time. Several runs are stitched together, so this is NOT a forecast issued at the reference time. Low/mid/high cloud and visibility are not archived (null).`;
  const pGem = prev && ctx.prov('om-gem-reconstructed', 'sky', 'reconstructed', prev.provenance, { model: 'gem_seamless', note: prevNote('GEM') });
  const pGfs = prev && ctx.prov('om-gfs-reconstructed', 'sky', 'reconstructed', prev.provenance, { model: 'gfs_seamless', note: prevNote('GFS') });
  const era = ctx.need('om-era5', (raw) => parseOpenMeteo(raw, 'archive (ERA5)'), 'ERA5 observed cloud');
  const pEra = era && ctx.prov('om-era5-observed', 'sky', 'observed', era.provenance, { model: 'era5', note: 'ERA5 reanalysis (0.25°): what the cloud actually was, not a forecast. Shown for comparison; no visibility.' });
  const clim = skyClimatology(ctx, def.id, wholeCatalog(ctx));
  ctx.disclosure.push(
    run ? `Sky (archived forecast): ECMWF IFS run of ${runInit}, retrieved from Open-Meteo's archive of complete runs.` : 'Sky: no archived ECMWF run was available.',
    'Sky (reconstructed): GEM and GFS total cloud stitched from forecasts made 1–2 days ahead; not a forecast anyone issued at the reference time, and without cloud layers or visibility.',
    'Sky (observed): ERA5 reanalysis is included for comparison only; it is what happened.',
    'No archived cloud ensemble exists for this night, so ensemble members are missing. Light pollution is not assessed yet.',
    `Climatology: ${ctx.counts.actClim} nights of GFZ definitive Kp and ${skyNights(ctx)} nights of ERA5 cloud per site, all from earlier years: observed history used as a baseline, never this night.`,
    `Sites: access status, OpenStreetMap data and each "checked" date reflect facts gathered in ${catalog.generatedAt.slice(0, 4)}, not on ${def.referenceNow.slice(0, 10)}; rules and lots may have differed then.`,
  );
  const sites = sitesWith(ctx, (site) => {
    const out: SkyScenario[] = [];
    const rl = run && locFor(ctx.points, run.value, site.id);
    if (rl && pRun) out.push(layered(ctx, 'ecmwf', 'deterministic', 'ecmwf_ifs', pRun, rl, 'ecmwf_ifs'));
    const pl = prev && locFor(ctx.points, prev.value, site.id);
    for (const [id, model, pid] of [['gem', 'gem_seamless', pGem], ['gfs', 'gfs_seamless', pGfs]] as const) {
      if (!pl || !pid) continue;
      const byN = [1, 2].map((n) => slotsOf(ctx, pl, `cloud_cover_previous_day${n}`, model));
      out.push({ id, kind: 'deterministic', model, total: offsets.map((n, i) => (n ? byN[n - 1]![i]! : null)), low: null, mid: null, high: null, visibilityM: null, provenanceId: pid });
    }
    const el = era && locFor(ctx.points, era.value, site.id);
    if (el && pEra) out.push(layered(ctx, 'observed-era5', 'observed', 'era5', pEra, el));
    return [...out, ...(clim.get(site.id) ?? [])];
  });
  return assemble(ctx, { bundleId: def.id, mode: 'replay', label: def.label, referenceNow: def.referenceNow }, { scenarios, observedRecent }, watches, sites);
}
