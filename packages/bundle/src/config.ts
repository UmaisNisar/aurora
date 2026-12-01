// What each bundle is built from. Changing anything here changes the data, so keep it explicit.

export const SLOTS = 72; // 36 h of 30-min slots
export const METHOD_VERSION = 'm0';
export const REGION = 'on';

/** Activity climatology (methodology §5.3): GFZ definitive Kp, 60 nights, ±30 days, 30 earlier years. */
export const ACT_CLIM = { n: 60, window: 30, yearsBack: 30 } as const;
/** Sky climatology (methodology §6): ERA5, 30 nights per site from the 3 previous years, ±15 days. */
export const SKY_CLIM = { n: 30, window: 15, yearsBack: 3 } as const;

/**
 * ECMWF IFS single runs exist on Open-Meteo for 00/12 UTC from March 2024. A run counts as issued before
 * referenceNow only if init + this lag ≤ referenceNow. ECMWF's dissemination schedule lists 12 UTC
 * steps 0–90 delivered about 18:12–19:34 UTC, so 8 h is a conservative margin.
 */
export const ECMWF_LAG_H = 8;
/** Previous-runs offset: an hour is taken from previous_dayN only if validTime − N·24 h + lag ≤ referenceNow. */
export const PREVIOUS_RUN_LAG_H = 6;

export interface ReplayDef {
  id: string;
  referenceNow: string;
  label: string;
  /** Why this night was chosen, from real data (shown in disclosure). */
  why: string;
}

export const REPLAYS: ReplayDef[] = [
  {
    id: 'replay-2024-05-10',
    referenceNow: '2024-05-10T21:00:00Z',
    label: 'Replay: 10–11 May 2024 (G5 storm), 5 pm Toronto — not live',
    why: 'The G5 storm of 10–11 May 2024: GFZ definitive Kp 8.33–9.0 in every block from 21 UTC 10 May to 12 UTC 11 May, with ERA5 mean total cloud of 28% over 10 points spread across the seed region (02–10 UTC).',
  },
  {
    id: 'replay-2025-11-11',
    referenceNow: '2025-11-11T22:00:00Z',
    label: 'Replay: 11–12 Nov 2025 (strong storm, overcast), 5 pm Toronto — not live',
    why: 'Chosen as a strong storm under poor skies: GFZ definitive Kp reached 8.67 (00–06 UTC 12 Nov), but ERA5 total cloud averaged 97% over 10 points spread across the seed region between 02 and 10 UTC, with no hour at or below 30% at any of them.',
  },
  {
    id: 'replay-2024-09-11',
    referenceNow: '2024-09-11T21:00:00Z',
    label: 'Replay: 11–12 Sep 2024 (late window, models disagree), 5 pm Toronto — not live',
    why: 'Chosen for a late, short window with conflicting cloud models: GFZ definitive Kp stayed at 2–3.7 until 06 UTC and only reached 5.67 (06–09 UTC) and 6.67 (09–12 UTC, mostly after dawn). GEM and GFS forecasts made a day earlier differed by more than 40 points in 2–8 of the 8 night hours at each of 10 points across the region (e.g. near Sibbald Point, GEM 8% vs GFS 99% mean cloud).',
  },
];

export const ATTRIBUTION = [
  'Weather data by Open-Meteo.com (CC BY 4.0) — https://open-meteo.com/',
  'Space weather: NOAA Space Weather Prediction Center (SWPC)',
  'Kp/Hp30: GFZ German Research Centre for Geosciences (CC BY 4.0) — Matzka et al. (2021), https://kp.gfz.de/',
  'Sites: © OpenStreetMap contributors (ODbL 1.0) — https://www.openstreetmap.org/copyright',
  'Magnetic latitude: AACGM-v2 via the aacgmv2 Python package (Shepherd 2014)',
];

/**
 * Live bundles use the magnetic latitude computed for the nearest date in seed-sites.json (the AACGM
 * pipeline runs for the 1st of each month) if it is within this many days; past it, mlat is missing.
 * AACGM latitude drifts about 0.1° a year here, so 45 days is under 0.02°.
 */
export const MLAT_MAX_DAYS = 45;
