/**
 * The shared contract between the data pipeline (scripts/, packages/providers), the forecast engine
 * (packages/core) and the UI (apps/web). Owned by the coordinator: change it only through them.
 *
 * Honesty rules encoded here:
 * - Every external value carries Provenance with an explicit DataOrigin. "recorded", "observed",
 *   "reconstructed" and "archived-forecast" are never interchangeable.
 * - Missing values are `null`, never a default number.
 * - Every engine output carries methodStatus "experimental" until calibration says otherwise.
 */

export type ISODate = string; // ISO-8601 UTC, e.g. "2026-11-30T02:00:00Z"

// ─── Provenance ────────────────────────────────────────────────────────────────────────────────

/**
 * Where a value came from, in plain terms.
 * - live: fetched live for this evaluation (Phase 2+).
 * - recorded: a real provider response captured at `retrievedAt` and replayed later unchanged.
 * - archived-forecast: a genuine forecast issued in the past (issuedAt is before the valid time),
 *   retrieved later from an archive.
 * - observed: what actually happened (e.g. GFZ definitive Kp, reanalysis cloud). Not a forecast.
 * - reconstructed: a scenario we assembled from observed or archived data for a replay. Not what
 *   anyone forecast at the time.
 * - derived: computed by us from other inputs (e.g. AACGM latitude, effective cloud).
 */
export type DataOrigin = 'live' | 'recorded' | 'archived-forecast' | 'observed' | 'reconstructed' | 'derived';

export type ComponentName = 'activity' | 'sky' | 'nowcast' | 'watch' | 'site' | 'climatology' | 'magnetic' | 'bundle';

export interface Provenance {
  id: string; // stable within a bundle; referenced from explanations
  component: ComponentName;
  provider: string; // "NOAA SWPC", "GFZ Potsdam", "Open-Meteo", "OpenStreetMap", ...
  product: string; // e.g. "noaa-planetary-k-index-forecast.json"
  url: string;
  origin: DataOrigin;
  retrievedAt: ISODate | null; // null only for derived values
  issuedAt: ISODate | null; // null when the provider states none (the UI says "issue time not stated")
  /**
   * How issuedAt is known. 'stated' = the product states it. 'published-header' = taken from the
   * server's Last-Modified header (the latest possible issue time; the UI says "published", not
   * "issued"). Absent = 'stated'.
   */
  issuedAtBasis?: 'stated' | 'published-header';
  validFrom: ISODate | null;
  validTo: ISODate | null;
  model?: string; // e.g. "gem_seamless", "GFZ SWIFT ensemble"
  licence: string; // e.g. "CC BY 4.0", "US Gov (presumed public domain)", "ODbL 1.0"
  note?: string; // plain-language caveat shown in Sources
}

// ─── Bundle (server/pipeline → client) ────────────────────────────────────────────────────────

/**
 * live: built from live fetches (Phase 2+).
 * recorded: built from real responses captured at one moment; replayed with referenceNow = capture time.
 * replay: a reconstruction of a past night (e.g. 10 May 2024). See Bundle.disclosure.
 */
export type BundleMode = 'live' | 'recorded' | 'replay';

export interface Bundle {
  schema: 1;
  bundleId: string;
  mode: BundleMode;
  /** Short banner text, always shown in the UI for non-live modes. */
  label: string;
  /** Plain-language statements of what is real, recorded, reconstructed or missing. Shown in Sources. */
  disclosure: string[];
  region: string; // "on"
  /** When this bundle was assembled. */
  issuedAt: ISODate;
  /** The instant the bundle represents. The engine's `now` for recorded/replay modes. */
  referenceNow: ISODate;
  methodVersion: string; // "m1"

  /** 30-minute slot grid for sky data and evaluation. slotStart is aligned to :00 or :30 UTC. */
  slotStart: ISODate;
  slotMinutes: 30;
  slots: number; // e.g. 72 (36 h)

  /** 3-hour block grid for Kp (blockStart aligned to 00/03/.../21 UTC, at or before slotStart). */
  blockStart: ISODate;
  blocks: number;

  activity: ActivityData;
  watches: Watch[];
  sites: Site[];
  provenance: Provenance[]; // every Provenance referenced anywhere in the bundle
  attribution: string[]; // required attribution lines
}

export interface ActivityData {
  /** Activity trajectories. The engine assigns weights from `kind`/`source` per the method config. */
  scenarios: ActivityScenario[];
  /** Recent observations for the timeline and nowcast persistence (most recent last). `time` is the START of the observed interval (Hp30: 30 min, Kp: 3 h); the value exists only once the interval has ended. */
  observedRecent: { time: ISODate; kp: number; index: 'Kp' | 'Hp30'; provenanceId: string }[];
}

export type ActivityScenarioKind = 'forecast' | 'climatology' | 'persistence' | 'observed';

export interface ActivityScenario {
  id: string; // "gfz-0".."gfz-9", "swpc", "clim-17", "observed"
  kind: ActivityScenarioKind;
  /** "gfz-ensemble" | "swpc-3day" | "gfz-definitive" ... */
  source: string;
  /** Kp per 3-hour block from Bundle.blockStart; null where the source gives no value. */
  kp3h: (number | null)[];
  provenanceId: string;
}

export interface Watch {
  id: string;
  issuedAt: ISODate;
  /** Verbatim product text (trimmed). Never paraphrased into a stronger claim. */
  text: string;
  maxG: number | null; // highest G level mentioned, if parseable
  validFrom: ISODate | null;
  validTo: ISODate | null;
  provenanceId: string;
}

// ─── Sites ────────────────────────────────────────────────────────────────────────────────────

/**
 * Night-access status. A fact about this specific place, never inferred from a park type.
 * - verified-night-access: an official source states night access here (sourceUrl + checkedAt required).
 * - public-parking-hours-unknown: mapped public parking, no hours known. "Check before you go."
 * - check-park-rules: inside a park/protected area whose night rules we have not verified for this site.
 * - posted-hours-closed-at-night: an official source or mapped opening_hours says closed at night.
 * - permit-required: mapped access=permit or an official source says a permit is needed.
 * - unknown: nothing reliable known.
 */
export type AccessStatus =
  | 'verified-night-access'
  | 'public-parking-hours-unknown'
  | 'check-park-rules'
  | 'posted-hours-closed-at-night'
  | 'permit-required'
  | 'unknown';

export interface AccessInfo {
  status: AccessStatus;
  /** One sentence shown to users, specific to this site. */
  note: string;
  sourceUrl: string | null; // official page or OSM object
  checkedAt: ISODate | null; // when a human/agent last checked sourceUrl
  parking: 'mapped' | 'unknown';
  walkInMeters: number | null;
  /** Shown Nov–Apr unless a source says the lot is maintained in winter. */
  winterCaveat: boolean;
}

export interface Site {
  id: string; // "on-0142"
  name: string;
  lat: number;
  lon: number;
  /** AACGM-v2 magnetic latitude at 110 km; null if not computed (engine → Can't tell). */
  mlat: number | null;
  /** Assumed northern-horizon elevation in degrees (5 default, 3 for an open water horizon). */
  horizonDeg: number;
  openWaterNorth: boolean;
  /** AACGM magnetic local time minus local apparent solar time, hours (pipelines/aacgm); absent on older bundles. */
  mltOffsetH?: number | null;
  /** Estimated Bortle class; null = light pollution not yet assessed (engine widens the range). */
  bortleEst: number | null;
  access: AccessInfo;
  /** OSM object or official page this site was taken from. */
  sourceUrl: string;
  sky: SiteSky;
  /**
   * Near-surface weather for the trip (temperature, wind), one value per 30-min slot from Bundle.slotStart, from the
   * deterministic forecast the sky shards fetch. Absent when that response has no such variables (replays, recorded
   * captures, or a live build from data fetched without them); null where a slot has no value. Never filled in.
   */
  weather?: SiteWeather;
  flags: string[]; // e.g. "outside-model-range" set by the engine, "seed-list" set by the pipeline
}

export interface SiteWeather {
  /** Air temperature at 2 m, °C. */
  temperatureC: (number | null)[];
  /** Wind speed at 10 m, km/h. */
  windKmh: (number | null)[];
  provenanceId: string;
}

export type SkyScenarioKind = 'deterministic' | 'ensemble' | 'climatology' | 'observed';

export interface SkyScenario {
  id: string; // "gem", "gfs", "ens-12", "clim-2019-05-10", "observed-era5"
  kind: SkyScenarioKind;
  model: string; // "gem_seamless", "gfs_seamless", "ecmwf_ifs025_ensemble", ...
  /**
   * Cloud per 30-min slot from Bundle.slotStart, percent 0–100, null where unavailable.
   * For hourly sources each hour's value fills both of its slots.
   */
  total: (number | null)[];
  low: (number | null)[] | null; // null when the model has no layers (ensembles)
  mid: (number | null)[] | null;
  high: (number | null)[] | null;
  visibilityM: (number | null)[] | null; // metres
  provenanceId: string;
}

export interface SiteSky {
  scenarios: SkyScenario[];
}

// ─── User preferences (device-local; the origin never leaves the device) ───────────────────────

export type RecState = 'cant-tell' | 'not-worth' | 'developing' | 'possible' | 'promising' | 'strong' | 'exceptional';

export const REC_STATE_ORDER: readonly RecState[] = [
  'cant-tell',
  'not-worth',
  'developing',
  'possible',
  'promising',
  'strong',
  'exceptional',
] as const;

export interface LatLon {
  lat: number;
  lon: number;
}

export interface TripPrefs {
  origin: LatLon; // on-device only, never sent; rounded to 0.01° (~1 km) before it is stored
  originLabel: string;
  maxDriveMin: number; // 30–480
  minState: RecState; // alert/highlight threshold
  minPct: number | null; // optional raw % threshold (0–1), experimental
  minWindowMin: number;
  /** Earliest departure; null = now (referenceNow in recorded/replay modes). */
  earliestDeparture: ISODate | null;
  /** Latest local hour the user wants to stay until (0–23), null = end of darkness. */
  latestLocalHour: number | null;
  timeZone: string; // IANA, e.g. "America/Toronto"
}

// ─── Drive estimates ──────────────────────────────────────────────────────────────────────────

export interface DriveEstimate {
  minutes: number;
  method: 'straight-line' | 'routing';
  /** e.g. "≈3 h 10 min (straight-line estimate, not a route)" */
  label: string;
  distanceKm: number;
}

// ─── Engine output ────────────────────────────────────────────────────────────────────────────

export type ActivityRegime = 'nowcast' | 'short' | 'beyond';
export type DarkClass = 'not-dark' | 'twilight-dark' | 'fully-dark';
export type MoonClass = 'negligible' | 'some' | 'bright';
export type ConfidenceLevel = 'low' | 'moderate' | 'high';
export type FreshnessStatus = 'fresh' | 'aging' | 'stale'; // stale = past the hard limit

export interface SlotView {
  time: ISODate; // slot start
  sunAltDeg: number;
  dark: DarkClass;
  moon: MoonClass;
  moonIllum: number; // 0–1
  moonAltDeg: number;
  kpReq: number | null;
  /** Forecast activity distribution for the slot's block (forecast members only). */
  kpMedian: number | null;
  kpMin: number | null;
  kpMax: number | null;
  /** Effective cloud per deterministic model id, percent. */
  ceffByModel: Record<string, number | null>;
  disputed: boolean;
  /** Weighted share of scenario pairs with this slot visible (0–1). */
  visibility: number;
  afterArrival: boolean;
  inWindow: boolean;
  inSecondChance: boolean;
}

export interface TimeWindow {
  start: ISODate;
  end: ISODate;
  minutes: number;
}

export interface ConfidenceFactor {
  name: 'lead' | 'activity-agreement' | 'sky-agreement' | 'freshness';
  score: 0 | 1 | 2;
  text: string; // plain language
}

export interface Confidence {
  level: ConfidenceLevel;
  factors: ConfidenceFactor[];
  weakest: string; // plain-language weakest factor
  caps: string[]; // plain-language reasons a cap forced Low
}

export interface ExplainItem {
  text: string;
  tone: 'positive' | 'neutral' | 'negative';
  provenanceIds: string[];
}

export interface InputFreshness {
  provenanceId: string;
  component: ComponentName;
  status: FreshnessStatus;
  ageMinutes: number | null;
  text: string; // e.g. "GFZ ensemble issued 2 h 10 min before the reference time"
}

export interface SiteEvaluation {
  siteId: string;
  state: RecState;
  /** The state before disabled-state and other caps were applied (e.g. "strong" shown as "promising"). */
  uncappedState?: RecState;
  /** Plain-language reasons for the state, including any caps applied. */
  stateReasons: string[];
  caps: string[];
  regime: ActivityRegime;

  drive: DriveEstimate;
  departure: ISODate; // earliest departure actually used
  arrival: ISODate;
  leaveBy: ISODate | null; // null when there is no window
  window: TimeWindow | null;
  secondChance: TimeWindow | null;
  leadMinutes: number | null; // reference now → window start

  /** Sighting chance (experimental). null when the state is cant-tell. */
  p: number | null;
  pLow: number | null;
  pHigh: number | null;
  /** The drive-adjusted value used for thresholds (methodology §10.2). */
  pEval: number | null;
  evmMinutes: number | null;
  evmLow: number | null;
  evmHigh: number | null;

  confidence: Confidence;
  /**
   * §12.2 component verification, over the dark slots after arrival, forecast members only (no climatology):
   * the activity forecast weight reaching kpReq in at least one slot, and the sky forecast weight with at least
   * one clear slot. Absent when the result is Can't tell.
   */
  components?: { activityReachShare: number; skyClearShare: number };
  slots: SlotView[];
  why: ExplainItem[];
  risks: ExplainItem[];
  freshness: InputFreshness[];
  overallFreshness: FreshnessStatus;

  methodVersion: string;
  policyVersion: string;
  methodStatus: 'experimental';
  flags: string[];
}

export type AppState = 'quiet' | 'monitoring' | 'developing' | 'opportunity' | 'stale' | 'cant-tell';

export interface EvaluationResult {
  appState: AppState;
  /** One sentence for the collapsed sheet. */
  headline: string;
  referenceNow: ISODate;
  bundleId: string;
  bundleMode: BundleMode;
  /** Sites within the user's max drive, ranked (methodology §10.2). */
  ranked: SiteEvaluation[];
  /** Sites outside the max drive (not evaluated in detail). */
  outOfRange: { siteId: string; drive: DriveEstimate }[];
  best: SiteEvaluation | null;
}
