# Aurora — Data Sources Register

> Status: Phase 0, 2026-11-29. One row per source we plan to use or have ruled out. **Verified**
> means fetched or tested live during Phase 0 (see the research notes for samples). Details, quotes
> and sources are in [research/](research/).
> Re-verify anything marked UNVERIFIED before depending on it.

## 1. Space weather

| Source | Endpoint | Use | Cadence / horizon | Licence / limits | Status |
|---|---|---|---|---|---|
| SWPC Kp forecast | `services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json` | Deterministic activity scenario, ≤ 3 days, 3-h blocks | Issue cadence UNVERIFIED | US Gov (presumed public domain, UNVERIFIED); no published rate limit; `max-age=60`; CORS open | **Verified** (2026 format: list of objects) |
| SWPC Kp observed | `…/products/noaa-planetary-k-index.json`, `…/json/planetary_k_index_1m.json` | Now/persistence, UI context | 1 min / 3 h | as above | Verified |
| SWPC real-time solar wind | `…/json/rtsw/rtsw_mag_1m.json`, `rtsw_wind_1m.json` (1.6 MB) | Nowcast, expedition | 1 min | as above | **Verified**; filter `active:true` (SOLAR1 active; ACE, IMAP present) |
| SWPC propagated wind | `…/products/geospace/propagated-solar-wind-1-hour.json` | Nowcast lead time | ~1 h | as above | Verified by the research agent |
| SWPC OVATION | `…/json/ovation_aurora_latest.json` (920 KB, 360×181) | Oval overlay; expedition nowcast. **Overhead probability, not visibility.** | ~5 min, 30–90 min lead | as above | **Verified** |
| SWPC alerts/watches | `…/products/alerts.json` | "Conditions developing", watches text | event-driven | as above | Verified by the research agent |
| SWPC 27-day outlook | `…/text/27-day-outlook.txt` | Context only beyond 72 h | weekly | as above | Verified by the research agent |
| **GFZ Kp ensemble** | `spaceweather.gfz.de/fileadmin/Kp-Forecast/CSV/kp_product_file_FORECAST_PAGER_SWIFT_LAST.json` | Activity scenarios (3-h) | 72 h; cadence UNVERIFIED | Forecast files: "as-is" disclaimer, no licence stated → **ask GFZ** | **Verified** (10 members seen) |
| **GFZ Hp30 ensemble** | `…/SW-Monitor/hp30_product_file_FORECAST_HP30_SWIFT_DRIVEN_LAST.json` | **Primary** activity scenarios (30-min) | 72 h | as above; **no CORS**, so server-side fetch only | **Verified** |
| GFZ Kp/Hp30 definitive + nowcast | `kp.gfz.de/app/json/?start=…&end=…&index=Hp30` | Climatological activity scenarios; verification truth | historical since 1932 (Kp) / 1995 (Hp30) | **CC BY 4.0** | Verified by the research agent |
| SWPC solar-wind products (old) | `…/products/solar-wind/*.json` | — | — | — | **404, removed**. Do not use. |
| SWPC view line | — | — | — | — | **Removed May 2026** |
| Canadian Space Weather Forecast Centre | spaceweather.gc.ca regional 0–6 h | Possible cross-check | 15 min | HTML only; licence unconfirmed | Not used in v1 |
| UAF aurora forecast | gi.alaska.edu | — | — | Re-displays SWPC | Not used |

## 2. Weather and sky

| Source | Use | Horizon / resolution | Licence / limits | Status |
|---|---|---|---|---|
| **Open-Meteo forecast** (`models=gem_seamless,gfs_seamless`; cloud total/low/mid/high, visibility) | Deterministic sky scenarios per forecast site | HRDPS/HRRR ~40 h, then regional/global; hourly | **Non-commercial free tier**. Limits: 600/min, 5,000/h, 10,000/day, 300k/month. **Every location costs ≥ 1 call** (≈1 per 10 series). Attribution "Weather data by Open-Meteo.com" next to the data. **CC BY 4.0**. POST for > ~6 KB of URL. | **Verified** (`X-RateLimit-Cost` measured) |
| Open-Meteo ensemble (ECMWF ENS, 51 members, total cloud only) | Sky scenarios for the shortlist | ~15 days, 6-hourly runs | Same terms; 5.1 calls per location | Verified |
| Open-Meteo historical / previous runs | Clear-sky climatology; cloud verification | archive | Same terms | Documented; to test in Phase 6 |
| **ECCC MSC GeoMet WCS (HRDPS)** | Fallback and commercial path: one GeoTIFF per hour for all of S. Ontario (128 KB) | 48 h, 2.5 km | **ECCC Data Servers End-use Licence: commercial OK**, no SLA | Verified (total cloud; layered cloud UNVERIFIED) |
| MET Norway Locationforecast | Possible fog cross-check | global | CC BY 4.0, User-Agent with contact required, ≤ 20 req/s | Verified (403 without UA) |
| NWS api.weather.gov | US expansion only | US | Public | Verified (404 for Ontario) |
| NASA GIBS / ECCC GeoMet GOES-East imagery | "Clouds now" display overlay | ~10 min | Public / ECCC licence | Verified by the research agent |
| GOES-19 clear-sky mask (AWS open data) | Cloud verification truth (Phase 6) | 5 min | NOAA open data | Documented; needs a server job |
| RainViewer | — | — | Radar only (satellite layer returned 0 frames), personal-use wording | Rejected |

## 3. Darkness and moon

| Library | Licence | Notes | Status |
|---|---|---|---|
| `suncalc` 2.1.4 | BSD-2 | v2 is ESM-only and uses **degrees**; `null` = "never that dark" | Verified against astronomy-engine (±2 s at −12°/−18°) |
| `astronomy-engine` 2.1.19 | MIT | Test oracle | Verified |

## 4. Light pollution

| Source | Licence | Use | Status |
|---|---|---|---|
| Falchi et al. 2016 World Atlas (artificial zenith brightness) | **CC BY-NC 4.0**, request form | v1 per-candidate SQM/Bortle estimate (non-commercial only) | Licence verified via B2FIND; **download not yet requested** |
| NASA Black Marble VNP46A4 (yearly) | Unrestricted | Commercial-safe replacement (radiance → glow proxy); north-sky glow index | Documented |
| lightpollutionmap.info | No reuse licence | **Link out only** unless the author grants permission | — |
| Known bias | VIIRS misses blue LED light, so estimates are **too dark**; snow cover is not modelled | Shown as a caveat | — |

## 5. Maps, routing, destinations

| Source | Use | Licence / limits | Status |
|---|---|---|---|
| **OpenFreeMap** tiles + style | Basemap | Free, commercial OK; "© OpenMapTiles, © OSM contributors"; no SLA, single maintainer | **Verified** (no key, CORS open) |
| Protomaps PMTiles | Basemap fallback (Ontario z13 ≈ 1.2 GB) | ODbL produced work | Verified sizes |
| MapLibre GL JS 6.20 | Renderer | BSD-3, WebGL2, ESM | Verified |
| **openrouteservice** (free key) | Matrix (≤ 3,500 elements/request) + directions, behind our proxy | **CC BY-SA 4.0** results; quotas (matrix 500/day, directions 2,000/day) **UNVERIFIED** (from a search snippet); retains requests for 7 days | Matrix cap verified in docs; **driving isochrones capped at 1 h** |
| OSRM demo (FOSSGIS) | Fallback only, after emailing the operators | ≤ 1 req/s, non-commercial, no heavy use | Verified policy (English) |
| Valhalla FOSSGIS | — | Isochrone ≤ 60 min, matrix ≤ 100 locations / 150 km | Rejected |
| Google, Mapbox, Stadia, GraphHopper, CARTO, MapTiler | — | Terms or non-commercial limits | Rejected (see research) |
| **Geofabrik OSM extracts** (Ontario 969 MB) | Candidate stops (parking, viewpoints, beaches, slipways, picnic sites, rest areas), water polygons | **ODbL**: our candidate file is a derivative database, published under ODbL | Verified |
| **CPCAD** (ECCC protected areas) | Night-rule tagging | OGL – Canada | Verified |
| Ontario Provincial Park Regulated | Flags candidates inside a provincial park. Night access is then **verified per park** from that park's own page (rules vary: campers, day-use hours, gates); until verified the label is "Inside a provincial park — check this park's night rules" | OGL – Ontario | Verified (boundaries) |
| Parks Canada places | National parks / sites | OGL – Canada | Verified; night rules per park UNVERIFIED |
| MRDEM 30 m (CanElevation) | Horizon check (v1.1) | OGL – Canada | Verified licence |
| DarkSky International list | Link out; hand-entered (Quetico is the only Ontario entry) | No data licence; no logos | Do not scrape |
| RASC Dark-Sky Preserves | Hand-curated from park pages | Site blocked fetches | UNVERIFIED |
| Overpass API | Development and QA only, never at runtime | Shared per-app quota | Flaky in testing |

## 6. Outcome data (calibration)

| Source | What | Terms | Status |
|---|---|---|---|
| In-app reports | Eye / camera / none / clouded out, per site and window | Ours; consent at report time | To build (Phase 5) |
| Aurorasaurus | 45k+ reports including **negative** ones (`see_aurora` true/false) | Undocumented endpoint, **no terms → ask permission first** | Not used until permitted |
| CARISMA magnetometers | Activity ground truth (research) | Open with acknowledgement | Later |
| SuperMAG | — | No redistribution | Offline research only |

## 7. Attribution (About & Data page + map control)

"© OpenStreetMap contributors" (link) · "© OpenMapTiles" · "Weather data by Open-Meteo.com"
(next to weather values) · "Space weather: NOAA SWPC" · "Kp/Hp30: GFZ German Research Centre for
Geosciences (CC BY 4.0)" · routing "© openrouteservice.org by HeiGIT | Map data © OpenStreetMap
contributors" · OGL – Canada / OGL – Ontario statements · light-pollution credit (Falchi et al.
2016) · Data Source: Environment and Climate Change Canada (if used).

## 8. If Aurora becomes commercial

Ads, subscriptions or paid tiers break: Open-Meteo free (→ paid plan or ECCC GeoMet), Falchi (→
Black Marble model), the OSRM demo, and possibly the ORS free plan (terms UNVERIFIED). OpenFreeMap,
NOAA, GFZ definitive (CC BY), ECCC, OSM (ODbL) and the OGL datasets survive. **Decide before any
public launch.**
