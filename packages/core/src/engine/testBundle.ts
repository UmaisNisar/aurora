// Test-only builders: small, hand-built synthetic bundles. Never used as product data.
import type { ActivityScenario, Bundle, Provenance, Site, SkyScenario, TripPrefs } from '../types/index.ts';

export const NOW = '2026-12-15T21:00:00Z'; // 16:00 in Toronto; darkness at the test site from ~23:00Z
export const SLOTS = 72;
export const BLOCKS = 13;
const hoursBefore = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

export function prov(id: string, component: Provenance['component'], over: Partial<Provenance> = {}): Provenance {
  return {
    id, component, provider: 'test', product: id, url: 'https://example.invalid', origin: 'recorded',
    retrievedAt: hoursBefore(0.5), issuedAt: hoursBefore(1), validFrom: null, validTo: null, licence: 'test', ...over,
  };
}

const fill = <T>(v: T | T[], n: number): T[] => (Array.isArray(v) ? v : new Array<T>(n).fill(v));

export const act = (id: string, kind: ActivityScenario['kind'], source: string, kp: number | (number | null)[], provenanceId: string): ActivityScenario =>
  ({ id, kind, source, kp3h: fill(kp, BLOCKS), provenanceId });

/** Cloud given as effective cloud: low = value, mid = high = 0, total = value. */
export function sky(id: string, kind: SkyScenario['kind'], cloud: number | (number | null)[], provenanceId: string): SkyScenario {
  const c = fill(cloud, SLOTS);
  const layered = kind !== 'ensemble';
  return {
    id, kind, model: id, total: c, provenanceId,
    low: layered ? c : null, mid: layered ? c.map(() => 0) : null, high: layered ? c.map(() => 0) : null,
    visibilityM: layered ? c.map(() => 20000) : null,
  };
}

export function site(over: Partial<Site> = {}): Site {
  return {
    id: 'on-test', name: 'Test site', lat: 46.5, lon: -81.0, mlat: 55.3, horizonDeg: 5, openWaterNorth: false, bortleEst: 2,
    access: { status: 'unknown', note: '', sourceUrl: null, checkedAt: null, parking: 'unknown', walkInMeters: null, winterCaveat: true },
    sourceUrl: 'https://example.invalid', flags: [],
    sky: { scenarios: [sky('gem', 'deterministic', 0, 'p-gem'), sky('gfs', 'deterministic', 0, 'p-gfs')] },
    ...over,
  };
}

export interface BundleOpts {
  gfz?: (number | (number | null)[])[]; // one entry per member
  swpc?: number | (number | null)[] | null;
  climAct?: number[]; // one constant Kp per member
  sites?: Site[];
  extraProv?: Provenance[];
  provOver?: Record<string, Partial<Provenance>>;
  over?: Partial<Bundle>;
}

export function bundle(o: BundleOpts = {}): Bundle {
  const gfz = o.gfz ?? new Array<number>(10).fill(9);
  const scenarios: ActivityScenario[] = gfz.map((kp, i) => act(`gfz-${i}`, 'forecast', 'gfz-ensemble', kp, 'p-gfz'));
  if (o.swpc !== null) scenarios.push(act('swpc', 'forecast', 'swpc-3day', o.swpc ?? 9, 'p-swpc'));
  (o.climAct ?? []).forEach((kp, i) => scenarios.push(act(`clim-${i}`, 'climatology', 'gfz-definitive', kp, 'p-clim')));
  const provs = [
    prov('p-gfz', 'activity'), prov('p-swpc', 'activity'), prov('p-clim', 'climatology', { origin: 'observed' }),
    prov('p-gem', 'sky'), prov('p-gfs', 'sky'), prov('p-ens', 'sky'), prov('p-csky', 'climatology', { origin: 'observed' }),
    ...(o.extraProv ?? []),
  ].map((p) => ({ ...p, ...(o.provOver?.[p.id] ?? {}) }));
  return {
    schema: 1, bundleId: 'test', mode: 'recorded', label: 'test', disclosure: [], region: 'on', issuedAt: NOW, referenceNow: NOW, methodVersion: 'm0',
    slotStart: NOW, slotMinutes: 30, slots: SLOTS, blockStart: NOW, blocks: BLOCKS,
    activity: { scenarios, observedRecent: [] }, watches: [], sites: o.sites ?? [site()], provenance: provs, attribution: [], ...o.over,
  };
}

/** Climatology and ENS for a site so confidence can reach Moderate/High. */
export function withSkyExtras(s: Site, ens = 0, ensN = 10, climSky = 100, climN = 10): Site {
  const extra = [
    ...Array.from({ length: ensN }, (_, i) => sky(`ens-${i}`, 'ensemble', ens, 'p-ens')),
    ...Array.from({ length: climN }, (_, i) => sky(`csky-${i}`, 'climatology', climSky, 'p-csky')),
  ];
  return { ...s, sky: { scenarios: [...s.sky.scenarios, ...extra] } };
}

export function prefs(over: Partial<TripPrefs> = {}): TripPrefs {
  return {
    origin: { lat: 46.3, lon: -81.0 }, originLabel: 'home', maxDriveMin: 480, minState: 'possible', minPct: null, minWindowMin: 30,
    earliestDeparture: null, latestLocalHour: null, timeZone: 'America/Toronto', ...over,
  };
}

/** Deterministic PRNG for property tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
