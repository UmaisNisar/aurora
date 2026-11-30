# Research: weather/cloud forecasts, uncertainty, darkness and light pollution

Status: research notes, 2026-11-29. Scope: cloud and weather forecast sources, forecast uncertainty,
darkness/twilight/moon, light pollution. Space weather, routing, destination data and hosting are
covered in other documents.

How this was checked: live requests were made on 2026-11-29 (about 01:40–01:55 UTC on 30 Nov) to
Open-Meteo, MSC GeoMet, MSC Datamart, api.weather.gov, MET Norway, NOAA's GOES bucket on AWS,
NASA GIBS and RainViewer. The licence and terms pages were fetched. The two JS astronomy libraries
were installed and compared. Anything not confirmed this way is marked **UNVERIFIED**.

---

## 1. Sources comparison

| Source | Coverage | Cloud fields (verified) | Resolution / step | Horizon | Updates | Free-use terms | Batching |
|---|---|---|---|---|---|---|---|
| **Open-Meteo Forecast API** | Global; picks a model per point | total, low, mid, high; visibility and precip probability for some models | Model's own grid; hourly; 15-min in N. America (RRFS) | Up to 16 days (varies by model) | Follows each model (HRRR hourly, others 6-hourly) | Free for **non-commercial** use only; data CC BY 4.0; 600/min, 5,000/h, 10,000/day, 300k/month | Comma-separated lat/lon, GET or POST; each location counted separately |
| **Open-Meteo Ensemble API** | Global | total cloud for GEFS, ECMWF ENS, GEM GEPS, ICON EPS, UKMO; low/mid/high **only ECMWF ENS returned values** | 0.25°-class; hourly output | 6.5–16 days | 6-hourly (UNVERIFIED per model) | Same as above | Same; each member counts as a variable |
| **MSC GeoMet (ECCC)** WMS/WCS | Canada + N. US (HRDPS 2.5 km, RDPS 10 km, GDPS 15 km, GEPS percentiles) | HRDPS total cloud (`HRDPS.CONTINENTAL_NT`), RDPS/GDPS TotalCloudCover, GEPS cloud percentiles | 2.5–15 km; hourly | HRDPS 48 h, RDPS 84 h | Every 6 h | ECCC Data Servers End-use Licence: **commercial use allowed**, attribution | WCS returns a GeoTIFF grid for a bounding box at one time; WMS GetFeatureInfo is one point per request |
| **MSC Datamart** (GRIB2) | Same models | HRDPS `TCDC` total cloud (no low/mid/high files seen in the HRDPS folder) | 2.5 km, hourly files | 48 h | Every 6 h | Same licence | Whole-domain files (~3 MB per hour per variable) |
| **NWS api.weather.gov** | **US only** (Ontario point returns 404) | `skyCover`, `visibility`, `ceilingHeight`, `probabilityOfPrecipitation` | 2.5 km NDFD grid; variable-length periods | About 7 days | About hourly | Open data, no fee; User-Agent required; rate limit not published | One grid point per request (`/gridpoints/{wfo}/{x},{y}`) |
| **NBM** (via Open-Meteo `ncep_nbm_conus`) | CONUS grid, which reached the test point at 45N 78.3W | total cloud only; visibility out to 79 h | Hourly | ~11 days | Hourly (UNVERIFIED) | via Open-Meteo terms | via Open-Meteo |
| **MET Norway Locationforecast 2.0** | Global; Nordic area is best | `cloud_area_fraction`, `_low`, `_medium`, `_high`, `fog_area_fraction` | Hourly for ~65 h, then 6-hourly (observed) | ~9 days | Every 6 h outside the Nordics | CC BY 4.0; identifying User-Agent **required** (403 without it); ≤20 req/s total; honour `Expires` | One point per request |
| **Pirate Weather** | Mostly US-focused (GFS/HRRR/NBM) | `cloudCover` (UNVERIFIED in this session) | — | — | — | API key; 10,000 calls/**month** free (docs) | One point per request |
| **Tomorrow.io free** | Global | cloud cover (UNVERIFIED) | — | — | — | 500 req/day, 25/h, 3/s (support article); non-commercial status UNVERIFIED | One point per request |
| **GOES-19 (GOES-East) ABI L2 on AWS** | W. hemisphere | Clear-sky mask `ABI-L2-ACM{C,F,M}`, cloud-top height/phase, COD | 2 km; CONUS every 5 min | Observation only | Live (~3–4 min latency observed) | NOAA open data | Whole-sector NetCDF files (~4.2 MB each, CONUS ACM) |
| **NASA GIBS GOES-East layers** | W. hemisphere | Imagery only (Band 13 IR, GeoColor, Air Mass) | 10-min frames | Observation only | Latest frame ~20–30 min old at test time | EOSDIS open data | WMTS tiles for the map |
| **GeoMet GOES-East layers** | W. hemisphere | Imagery only (`GOES-East_2km_NightMicrophysics`, `..._NightIR`, `..._1km_DayCloudType-NightMicrophysics`) | — | Observation only | — | ECCC licence; bulk tile retrieval prohibited | WMS for the map |
| **RainViewer** | Global radar | **Precipitation only.** Its `satellite.infrared` array returned **0 frames** | — | 2 h past (13 frames); nowcast returned 0 frames | — | Personal/educational; attribution | Tiles |
| **OpenWeatherMap maps 1.0** | Global | `clouds_new` tile layer (model-based; source UNVERIFIED) | — | Current | — | Free plan 60 calls/min, 1M/month, ODbL, commercial use allowed with attribution | Tiles; API key sits in the tile URL |

---

## 2. Per-source details

### 2.1 Open-Meteo forecast API (verified by live requests)

**Test request** (one Ontario point near Bancroft plus one near North Bay, two models):

```
GET https://api.open-meteo.com/v1/forecast?latitude=45.0,46.3&longitude=-78.3,-79.4
    &hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,precipitation_probability
    &models=gem_hrdps_continental,gfs_hrrr&forecast_hours=6&timezone=America/Toronto
```

Response shape:
- A **JSON array**, one object per location. The object for the second location carries `location_id: 1`.
- Each object has `latitude`/`longitude`, snapped to the grid cell (45.00195, −78.31146), plus
  `elevation`, `timezone`, `utc_offset_seconds`, `hourly_units` and `hourly`.
- With more than one model, every series is suffixed with the model name, for example
  `cloud_cover_low_gem_hrdps_continental` and `visibility_gfs_hrrr`.
- A variable that a model does not provide comes back as an **array of nulls**. Its unit shows as
  `"undefined"` rather than the request failing. HRDPS gave null for both `visibility` and
  `precipitation_probability`.
- Sample, first hour at point 1: HRDPS total 65% (low 32 / mid 33 / high 9); HRRR total 100%
  (low 81 / mid 100 / high 100). The two models disagree strongly at the same hour, which is exactly
  the signal described in section 4.

**Response headers expose cost:** `X-RateLimit-Cost`, `X-RateLimit-Limit: 600.0`,
`X-RateLimit-Remaining`, `X-RateLimit-Window: 60`.

**How calls are counted.** Measured from `X-RateLimit-Cost`, and consistent with the pricing page
rule ("more than 10 weather variables or … more than 2 weeks for a single location are considered
multiple API calls", fractional):

| Request | Cost |
|---|---|
| 1 location, 1 variable, 7 days | 1.0 |
| 1 location, 6 variables, 16 days | 1.0 |
| 1 location, 4 variables × 6 models (= 24 series) | 2.4 |
| 2 locations, 6 variables × 2 models (12 series each) | 2.4 |
| 100 locations, 4 variables, default model | **100.0** |
| 100 locations, 4 variables × 2 models (8 series) | 100.0 |
| Ensemble: 1 location, `cloud_cover`, GEFS + ECMWF ENS + GEM (103 member series) | **10.3** |

The working rule is cost ≈ Σ over locations of max(1, series/10) × max(1, days/14). Here a "series"
is one variable × one model, or one ensemble member. A multi-location request saves HTTP round trips
but not quota.

**Per-minute budget caveat (observed).** A single POST with 1,000 locations was accepted with
HTTP 200. The next request then got **HTTP 429 with `X-RateLimit-Remaining: 0`** until the 60-second
window reset. Batches must be sized and spaced to stay under 600 units a minute. GET with 1,000
locations failed with **HTTP 414** (URL too long, ~6 KB of latitudes alone). Use POST
(form-encoded, confirmed working) for large batches.

**Model availability at 45.0N, −78.3W** (non-null hours counted from 00 UTC 30 Nov, `forecast_days=16`):

| `models=` | total / low / mid / high | visibility | precip prob. | hours with data |
|---|---|---|---|---|
| `gem_hrdps_continental` (2.5 km) | yes | **null** | **null** | 43 |
| `gem_regional` (RDPS) | yes | null | null | 79 |
| `gem_global` / `gem_seamless` | yes | null | yes | ~230 (cloud) |
| `gfs_hrrr` (3 km, CONUS domain reaches southern Ontario) | yes | yes | yes | 43 |
| `gfs_global` / `gfs_seamless` | yes | yes | yes | 379 |
| `ncep_nbm_conus` | total only | yes (79 h) | yes | 265 |
| `ecmwf_ifs025` (3-hourly native, per metadata) | yes | null | yes | 351 |
| `ecmwf_ifs` | yes | yes | yes | 349 |
| `ecmwf_aifs025_single` | yes | null | null | 360 |
| `icon_seamless` / `icon_global` | yes | null | yes | 169 |
| `metno_seamless` | yes | yes | yes | 351 |
| `ukmo_seamless` | yes | yes | yes | 157 |
| `best_match` (default) | yes | yes | yes | 379 |

Notes:
- **Run metadata endpoint:** `https://api.open-meteo.com/data/{dataset}/static/meta.json`, where
  `{dataset}` is for example `cmc_gem_hrdps`, `ncep_hrrr_conus`, `ncep_gfs013`, `ecmwf_ifs025` or
  `dwd_icon`. It gives `last_run_initialisation_time`, `last_run_availability_time`,
  `data_end_time` and `update_interval_seconds`. At test time HRDPS showed an 18Z run available at
  21:28Z (about 3.5 h latency), ECMWF IFS 18Z was available at 01:03Z, and HRRR was hourly. The app
  can show users "forecast issued at …" from this endpoint, and use it to avoid refetching unchanged
  data. The `cmc_gem_rdps` metadata was stale (May 2026) even though `gem_regional` returned current
  data, so the dataset name for RDPS is probably different (UNVERIFIED).
- **Coverage of the arrival window.** The window opens 6–30 h ahead and can run several hours past
  that, so the latest needed hour is roughly +36 h. HRDPS and HRRR 48-hour runs reached about
  +40 h from the time of the request. In the worst case, just before the next run lands, they reach
  about +38 h. That is enough but tight. Beyond that, `gem_seamless` / `gfs_seamless` blend into
  the coarser RDPS/GDPS and GFS automatically.
- **Definitions** (docs): low = "clouds and fog up to 3 km", mid = 3–8 km, high = from 8 km.
  `precipitation_probability` is "derived from ensemble models" (0.25°). Thin high cirrus matters
  less for bright aurora than low stratus, so the layers are worth keeping (see section 4).
- **Previous Runs API** (`previous-runs-api.open-meteo.com`, verified working) returns
  `cloud_cover_previous_day1..N`. These are the forecasts made 1, 2, … days earlier for the same
  hours. It lets the app **measure its own lead-time skill per region** for free (section 5).
- **Terms** (open-meteo.com/en/terms, fetched): non-commercial means "private or non-profit websites
  or apps that do not have subscriptions or advertising". A donation or tip jar is allowed.
  Limits are 10,000/day, 5,000/h, 600/min, and 300,000/month in the comparison table. Limits are
  "applied by IP addresses and application". The page warns that Vercel, Netlify and Render users
  "might be rate-limited earlier" because those IPs are shared, and suggests Cloudflare Workers.
  Data is CC BY 4.0. Attribution "Weather data by Open-Meteo.com" with a link must appear **next to
  where the data is displayed**.
- **Paid plans:** Standard is 1M calls/month and does **not** include the Ensemble API. Professional
  is 5M calls/month and includes Ensemble. **Prices are not shown on the pricing page (UNVERIFIED).**
- **Self-hosting:** the code is AGPLv3. The README says it can be self-hosted "with Docker or the
  prebuilt package for Ubuntu 22.04", can "access the public Open-Meteo database remotely and cache
  requested data locally", and that the database is mirrored on the AWS Open Data programme.
  Whether a free-tier VM is big enough is UNVERIFIED. Upstream data licences still apply: most are
  CC BY, UK Met Office is **CC BY-SA**, NOAA is public.

### 2.2 Open-Meteo Ensemble API (verified)

`https://ensemble-api.open-meteo.com/v1/ensemble?...&hourly=cloud_cover&models=gfs025,ecmwf_ifs025,gem_global_ensemble`

The response has one series per member, for example `cloud_cover_member07_ecmwf_ifs025_ensemble`,
plus a control series per model.

| Ensemble (key suffix) | Members incl. control | `cloud_cover` horizon | low/mid/high | visibility |
|---|---|---|---|---|
| `ncep_gefs025` | 31 | 237 h | null | **yes** |
| `ecmwf_ifs025_ensemble` | 51 | 351 h | **yes** | null |
| `gem_global_ensemble` | 21 | 384 h | null | null |
| `icon_seamless_eps` | 40 | 169 h | null | null |
| `ukmo_global_ensemble_20km` | 18 | 235 h | not tested | not tested |

The cost was 10.3 for 103 member series at one point, so a full three-model ensemble costs about
10 calls per destination. There is **no Canadian regional ensemble (REPS)** in Open-Meteo. GeoMet
does expose REPS member cloud layers (`REPS.MEM.ETA_NT.01…`) and GEPS cloud percentiles
(`GEPS.DIAG.3_NT.ERC10/25/50/75/90`).

### 2.3 Environment and Climate Change Canada (verified)

- **Licence:** it is not "OGL-Canada". The licence page names the *ECCC Data Servers End-use Licence*
  (header "Version 2.1.1 – August 2026", body says 2.1; the mismatch is on the page itself). It grants
  "a worldwide, royalty-free, perpetual, non-exclusive licence … including for commercial purposes".
  Required attribution is "Data Source: Environment and Climate Change Canada". The data is provided
  "as is", with no service-level agreement.
- **Usage policy** (open-data/usage-policy): contact MSC at ≥86,400 requests/day. "Bulk and batch
  retrieval of WMS tiles is prohibited." Build local archives from Datamart, not GeoMet. Datamart
  curl/wget is "reserved for ad hoc data retrieval", and operational users should use AMQPS
  notifications (Sarracenia). A descriptive User-Agent is expected.
- **GeoMet WMS GetFeatureInfo** (point query) works and is fast (0.29 s). For example,
  `LAYERS=HRDPS.CONTINENTAL_NT&INFO_FORMAT=application/json&TIME=…` returned
  `{"value":100,"title_en":"HRDPS.CONTINENTAL - Total cloud cover [%]","dim_reference_time":"2026-11-29T18:00:00Z"}`.
  It covers one point and one hour per request. 200 destinations × 12 h is 2,400 requests per
  refresh, which is legal under the 86,400/day threshold but wasteful.
- **GeoMet WCS GetCoverage is the practical batch path.** One request returned a 128 KB GeoTIFF of
  HRDPS total cloud for the whole box 42–50N, 84–74W at 0.05°:
  `SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=HRDPS.CONTINENTAL_NT&SUBSET=x(-84,-74)&SUBSET=y(42,50)&RESOLUTION=x(0.05)&RESOLUTION=y(0.05)&FORMAT=image/tiff&TIME=…`.
  One request per forecast hour covers every destination in the box, so 48 requests (about 6 MB)
  per 6-hour run. The time dimension in the capabilities was `2026-11-29T18:00Z/2026-12-01T18:00Z/PT1H`,
  with reference times kept for about 36 h.
- **Datamart path:** `https://dd.weather.gc.ca/YYYYMMDD/WXO-DD/model_hrdps/continental/2.5km/HH/FFF/`.
  The tree is dated, and the old `/model_hrdps/…` path without a date returns 404. The file
  `…_MSC_HRDPS_TCDC_Sfc_RLatLon0.0225_PT012H.grib2` is 3.08 MB. Only `TCDC` (total) was found among
  cloud files in the forecast-hour folder. It needs GRIB2 decoding (eccodes) on a server, so it is
  heavier than WCS.
- **Why this matters:** it is the only source here that is high-resolution for Canada, free and
  **commercially licensed**. It is the fallback if Open-Meteo's non-commercial terms stop fitting.

### 2.4 NOAA/NWS and NBM (verified)

- `api.weather.gov/points/{lat},{lon}` returns 404 for an Ontario point, so it is **US only**. For
  Duluth it gave `gridpoints/DLH/91,70`. The grid response has 68 properties, including `skyCover`
  (percent, ISO-8601 interval `validTime`s such as `PT2H`), `visibility`, `ceilingHeight`,
  `probabilityOfPrecipitation` and `lowVisibilityOccurrenceRiskIndex`. `Cache-Control` was
  `max-age=3600`.
- Docs: "A User Agent is required", the rate limit "is not public information", errors clear
  "typically within 5 seconds", "Proxies are more likely to reach the limit", and the data is "free
  to use for any purpose". No SLA.
- It costs one request per grid point, plus one `/points` lookup that can be cached. It is useful
  later as a second US opinion (forecaster-edited sky cover). Open-Meteo already covers NBM and HRRR
  for v1.

### 2.5 MET Norway Locationforecast 2.0 (verified)

- `/complete` returned `cloud_area_fraction`, `_low`, `_medium`, `_high`, `fog_area_fraction`,
  `dew_point_temperature` and others. It gave 93 steps: 65 hourly, then 27 six-hourly. `Expires` was
  30 min after the request.
- Without a User-Agent it returned **403**. The terms require an identifying UA with a contact,
  total traffic **< 20 req/s per application across all users**, no repeat before `Expires`,
  `If-Modified-Since`, **at most 4 decimal places** in coordinates (403 otherwise), and CC BY 4.0
  attribution. For non-Nordic points: "should not be repeated more often than every 3rd hour".
- Which global model feeds non-Nordic points is **UNVERIFIED** (believed to be ECMWF). Commercial
  use is not addressed beyond CC BY. It is a useful **independent cross-check with a real fog
  field**. Open-Meteo `metno_seamless` already proxies it (that is the Nordic model blended with
  ECMWF).

### 2.6 Others (partly verified)

- **Pirate Weather:** the docs describe "GFS, HRRR and NBM forecasts via a JSON API". The free tier
  is 10,000 calls/**month** (raised for donors). It is open source. 10k/month is far too small for
  200 points refreshed hourly. Field list and licence are UNVERIFIED.
- **Tomorrow.io free:** 500/day, 25/hour, 3/s (support article). That is too small, and the licence
  for non-commercial or commercial use is UNVERIFIED.
- Neither adds a model that Open-Meteo lacks, so neither is recommended.

### 2.7 Satellite "now-ish" cloud and map overlays (verified as noted)

- **GOES-19 is GOES-East** in the `noaa-goes19` bucket. `ABI-L2-ACMC` (clear-sky mask, CONUS) files
  arrive every 5 min at about 4.16 MB NetCDF each. The newest file was written about 3 min after
  scan end. `noaa-goes16` had no ACMC files for day 334, so code must target G19.
- **Using ACM values needs a server job.** It has to read NetCDF4, convert the geostationary fixed
  grid to lat/lon, and sample the destinations. That is a Python cron job, not a browser task.
- **Known limits** (general knowledge of ABI products, **UNVERIFIED** against the ATBD in this
  session):
  - At night the mask uses infrared only, so it is weaker on low stratus and fog over cold or snowy
    ground, which is exactly the Ontario winter case.
  - Pixel size and parallax grow with latitude, poor beyond about 60N.
  - CONUS-sector northern extent over Canada is unchecked; the full disk (`ACMF`, 10 min) covers
    everything.
- **Cheapest honest "now" view is imagery, not values.** It shows the user the clouds; it does not
  produce a score.
  - **NASA GIBS WMTS:** `GOES-East_ABI_Band13_Clean_Infrared` and `GOES-East_ABI_GeoColor` (GeoColor
    is night IR plus city lights), 10-minute frames, latest about 20–30 min old at test time. No
    key, EOSDIS open data.
  - **GeoMet WMS:** `GOES-East_2km_NightMicrophysics`, which separates low stratus and fog from
    clear sky at night better than plain IR.
- **Forecast-cloud map overlay:** GeoMet WMS `HRDPS.CONTINENTAL_NT` / `RDPS_10km_TotalCloudCover` /
  `GDPS_15km_TotalCloudCover` with a `TIME` parameter. It is commercially licensed. Normal
  interactive WMS use is fine, but **pre-fetching tiles in bulk is prohibited**.
- **RainViewer:** radar precipitation only now. `satellite.infrared` came back empty, and
  `radar.nowcast` was also empty.
- **OpenWeatherMap `clouds_new`:** model-based tiles. The free plan allows commercial use with
  attribution, but the API key is exposed in tile URLs unless proxied. Lower priority than GIBS or
  GeoMet.
- **Open-Meteo has no tile service** for clouds. Its docs show only point/grid JSON, CSV and XLSX.

---

## 3. Recommended v1 choices ($0 budget)

**Primary forecast source is Open-Meteo, called from a shared server cache, not per user.**
Destinations are a curated, mostly fixed catalogue, and the forecast for a destination does not
depend on who asks. So refresh the **catalogue** on a schedule and serve cached JSON. API usage then
does not grow with the number of users.

Deterministic request per destination (≤10 series, so cost 1.0):
`models=gem_seamless,gfs_seamless` with `cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility`.
That is 10 series. Seamless blending gives HRDPS/HRRR-class detail near-term and falls back to
regional and global models further out.
- Alternative: `gem_hrdps_continental,gfs_hrrr` plus `ecmwf_ifs025` as a third opinion. That is
  3 × 4 = 12 series, so cost 1.2.

**Call-volume arithmetic** (free tier: 10,000/day, 5,000/h, 600/min, 300k/month):

| Plan | Per refresh | Refreshes/day | Calls/day | Calls/month | Fits? |
|---|---|---|---|---|---|
| 200 destinations, deterministic, hourly | 200 | 24 | 4,800 | 144,000 | Yes |
| 200 destinations, deterministic, 3-hourly | 200 | 8 | 1,600 | 48,000 | Yes, comfortably |
| + ECMWF ENS `cloud_cover` (51 members ⇒ 5.1 each), 6-hourly | 1,020 | 4 | 4,080 | 122,400 | Yes, combined with hourly deterministic is 8,880/day, tight |
| + full 3-model ensemble (10.3 each), 6-hourly | 2,060 | 4 | 8,240 | 247,200 | **No** with hourly deterministic (13,040/day) |
| 500 destinations, deterministic, hourly | 500 | 24 | 12,000 | 360,000 | **No** |

Recommended budget: deterministic for all destinations every 1–3 h, plus ECMWF ENS total cloud every
6 h. Total ≤ about 9k/day for 200 destinations.

Ways to cut it further:
1. **Deduplicate by grid cell.** Many nearby destinations share an HRDPS or HRRR cell. The response
   gives the snapped lat/lon to key on.
2. Fetch ensembles only for the **shortlist** a user is actually comparing, for example the top 20,
   on demand with a 6-hour cache.
3. Skip refreshes when `meta.json` shows no new run. HRDPS, GFS and ECMWF only change every 6 h, so
   hourly refreshes mostly re-download identical data. HRRR is the hourly one.

**Rate shaping:** keep each request ≤100 locations (≤100 units). Space requests so the total stays
under 600 units per rolling 60 s, for example 5 requests a minute. Use POST for large batches,
because GET over about 6 KB of URL gets HTTP 414. Read `X-RateLimit-Remaining` and back off on 429.

**Decision: where the calls come from.**

| Option | Pros | Cons |
|---|---|---|
| A. Shared server cron (catalogue refresh) | Cost does not grow with users; one place for attribution, caching and run metadata | Hosting IP may be shared (Vercel/Render/GitHub Actions) and "rate-limited earlier"; Open-Meteo suggests Cloudflare Workers |
| B. Browser calls Open-Meteo directly | Each user's own IP quota; no server | 200-destination query ≈ 200+ units per user per search; no cross-user cache; "limits by application" wording is ambiguous; harder to fall back |
| C. Hybrid: cron for catalogue, browser on-demand for ensemble shortlist | Spreads ensemble cost | Two code paths |

**Canada backup and commercial path:** MSC GeoMet WCS HRDPS (total cloud, commercial licence), with
one GeoTIFF per hour per region.

**"Now" check:** GIBS / GeoMet GOES-East imagery overlay (display only). A GOES-19 ACM sampling job
is v2.

**Attribution strings needed:**
- "Weather data by Open-Meteo.com" (linked, next to the data)
- "Data Source: Environment and Climate Change Canada"
- NASA GIBS / NOAA GOES credit
- MET Norway CC BY, if used

---

## 4. Uncertainty approach

What the evidence says:
- **Cloud cover is one of the least skilful surface variables.** ECMWF found that HRES skill for
  instantaneous total cloud cover in Europe "becomes negative as early as on day 2" relative to
  climatology, versus beyond day 5 for 2 m temperature. "Positive forecast skill for instantaneous
  total cloud cover in the mid-latitudes extends only out to days 2–3." Time-averaged cloudiness
  gains about 2 forecast days of skill. (Haiden, Forbes, Ahlgrimm, Bozzo, *The skill of ECMWF
  cloudiness forecasts*, ECMWF Newsletter 143, 2015, doi:10.21957/lee5bz2g.)
- **Ensemble mean or median beats any single run, especially short-range.** "Both MEDIAN and MEAN
  show considerably higher skill, and a smaller loss of skill with lead time". "Ensemble-derived
  quantities … extend the skilful range by 1–2 days". Mid-latitude ensemble error and spread "match
  reasonably well". Single deterministic runs overpredict 0 and 8 okta, which is the U-shape. (Same
  source.)
- **Skill decays roughly exponentially with lead time,** with a forecast "half-life" of 2.5–4.5 days
  for instantaneous cloud fraction. Boundary-layer (low) cloud is the **least** skilful, mid-level
  the most. (Hogan, O'Connor & Illingworth, *Verification of cloud-fraction forecasts*, QJRMS 135:
  1494–1511, 2009, doi:10.1002/qj.481.)
- **Winter low stratus is systematically underestimated** over continental Europe (Haiden &
  Trentmann 2015, cited in the newsletter). Its transfer to Ontario winter is plausible but
  **UNVERIFIED**. No North-America-specific HRDPS or HRRR night-time cloud verification was located
  in this session (open question).
- Ensembles of total cloud cover are often under-dispersive and uncalibrated (Baran et al.,
  ML post-processing of TCC). This was seen in a search snippet only, so treat it as **UNVERIFIED
  detail**.

Proposed approach for v1, plainly labelled to users as a rough guide:
1. **Window metric per destination:** over the viewing window (arrival to arrival + N h, dark hours
   only), compute the **fraction of hours with total cloud ≤ about 30%**. Also compute the longest
   clear run. Do not use a single-hour value. Averaging over time is also what the verification
   literature shows to be more skilful.
2. **Weight low cloud more than high cloud.** Low or mid cloud blocks aurora. Thin high cirrus often
   only dims it. Suggested "effective cloud" = max(low, mid, 0.5·high). The 0.5 weight is a
   **heuristic, not verified**.
3. **Agreement signal:** compare GEM vs GFS (vs ECMWF) series. If they differ by more than about
   40 points, label the hour "models disagree". The live test showed HRDPS 65% vs HRRR 100% at the
   same hour.
4. **Ensemble probability** (when fetched): P(clear) = share of ECMWF ENS members with cloud ≤ 30%,
   averaged over the window. Show it as a band ("about 3 in 10 forecasts clear"), not a precise
   percentage.
5. **Lead-time honesty:** show forecast age (from `meta.json`). Widen the "uncertain" label as lead
   time grows past about 24 h.
6. **Self-verification (free):** log the forecasts, then compare with the Previous Runs API and later
   analyses or GOES ACM to calibrate thresholds per region. Do not claim calibrated probabilities
   until that is done.

---

## 5. Darkness and moon approach

- **Thresholds:** civil −6°, nautical −12°, astronomical −18° solar altitude. Bright aurora is
  visible from about −12°. Faint aurora needs about −15° to −18°. Recommendation: a window hour is
  "dark" if the sun is ≤ −12°, with a "fully dark" tier at ≤ −18°.
- **High-latitude summer:** at 60N on 21 June, suncalc returned `night = null` and
  `nauticalDusk = null` (no −12° or −18° that day). The code must treat a null as "never gets that
  dark", not as an error. This matters when the design extends north.
- **Moon:** sky brightening scales with illuminated fraction × altitude. The standard reference model
  is Krisciunas & Schaefer 1991, PASP 103:1033 (not fetched this session).

  | Moon state | Label |
  |---|---|
  | Below the horizon, or illumination < about 25% | Negligible |
  | Illumination 25–60% and above the horizon | "Some moonlight" |
  | Illumination > 60% and altitude > 10° | "Bright moon: faint aurora hidden; strong displays still visible" |

  These cut-offs are **heuristic, UNVERIFIED** against observations. Moon azimuth relative to north
  matters too, because the aurora is usually low in the north from Ontario.
- **Libraries** (installed and compared 2026-11-29):

  | Library | Version | Licence | Notes |
  |---|---|---|---|
  | `suncalc` | 2.1.4, published 2026-11-10 | BSD-2-Clause (LICENSE file; the npm `license` field is empty) | **Breaking change from 1.x:** ESM-only default import (`import * as SunCalc`), all angles in **degrees** (1.x used radians), `alwaysUp` / `alwaysDown` flags. README accuracy: sun about 0.08°, moon about 0.09°, rise/set about 15 s. Tiny. |
  | `astronomy-engine` | 2.1.19, published 2023-12-14 | MIT | ±1 arcminute vs NOVAS. About 116 KB minified (README). `SearchAltitude` gives exact −12°/−18° crossings; `Illumination` gives phase fraction and magnitude. |

  At 45N 78.3W on 30 Nov 2026:
  - Nautical dusk: 22:43:07.7Z (suncalc) vs 22:43:05.5Z (astronomy-engine).
  - Astronomical dusk: 23:18:26.5Z vs 23:18:24.4Z.
  - Moon illuminated fraction: 0.625 in both.
  - Above the horizon over 30 days, altitudes agreed within 0.006° (sun) and 0.010° (moon). Below
    the horizon they differ by up to 0.33° because the libraries apply refraction differently. That
    is harmless for twilight, since the time crossings still agree within about 2 s.

  **Recommendation:** `suncalc` 2.x for size, run on the client for each hour of the window.
  `astronomy-engine` if exact altitude crossings are wanted.

---

## 6. Light-pollution approach

**Datasets** (verified as noted):

| Dataset | Licence | Format / resolution | Fit |
|---|---|---|---|
| Falchi et al. 2016, *World Atlas of Artificial Night Sky Brightness*, GFZ doi:10.5880/GFZ.1.4.2016.001 | **CC BY-NC 4.0** since 13 Nov 2019 (B2FIND record) | 2.9 GB GeoTIFF, 30″ grid, artificial zenith radiance in mcd/m². FTP access **by request form**. GFZ landing page refused connection in this session. | Best ready-made sky-brightness model, but **non-commercial only**, and the data is from 2014–2015. |
| NASA Black Marble VNP46A4 / VJ146A4 (yearly) | "Openly shared, without restriction" (EOSDIS data use guidance) | HDF5/HDF-EOS5, 15″ (~500 m), tiled `hXXvYY`, 2012–present | Up-to-date **upward radiance**, not sky brightness. Needs a propagation model. Commercial-safe. |
| EOG (Colorado School of Mines) VNL v2.x annual | Described as public domain in the Google Earth Engine catalogue; EOG page wording not seen (**UNVERIFIED**); free registration | GeoTIFF, 15″ | Alternative to Black Marble |
| lightpollutionmap.info | No general reuse licence found. Tile service and raster query API by **emailing the author** (contact on the site). Credit "Jurij Stare, www.lightpollutionmap.info" plus NASA Black Marble. Its RGB GeoTIFF downloads have no stated licence. | Web map | **Do not embed or scrape without written permission.** Link out to it instead. |
| Globe at Night | Yearly CSV/KMZ archives 2008–2021 exist. **No reuse licence found (UNVERIFIED).** | Point observations | Validation only, sparse |

**Offline per-point estimate (cheap):**
1. Destinations are static, so **precompute at build time** and store `sqm_est`, `bortle_est`,
   `ratio_artificial` and a `north_glow` index per destination. No runtime raster is needed, and for
   a few hundred points it is a few KB.
2. Non-commercial v1 can sample Falchi directly. It gives artificial brightness *B*
   (mcd/m²). Total = *B* + natural ≈ 0.171 mcd/m², which corresponds to 22.0 mag/arcsec² (the
   convention lightpollutionmap.info states). SQM ≈ −2.5·log10(total[cd/m²] / 108000). Check:
   0.171 mcd/m² gives 22.0.
3. Commercial-safe alternative: from VIIRS yearly radiance, compute a distance-weighted sum of
   upward radiance within about 100–200 km, with weights falling off as about d^−2.5 (Walker's
   law-like). Fit coefficients to a handful of public SQM measurements. This is a **rough proxy;
   accuracy UNVERIFIED**. Calibrating it against the NC Falchi grid for a commercial product is a
   licensing grey area, so avoid it.
4. **North-sky glow:** the aurora is viewed low in the north from Ontario. Zenith brightness
   understates a city dome to the north (Sudbury, North Bay). Add an index made from radiance in a
   ±45° north-facing sector within about 80 km.
5. Bortle is not a measured quantity. Map SQM to Bortle using the common approximate bands:
   - ≥21.75 → 1
   - 21.6 → 2
   - 21.3 → 3
   - 20.8 → 4
   - 20.3 → 5
   - 19.25 → 6
   - 18.5 → 7
   - below that → 8–9

   Label it "estimated". A coarse map overlay, if wanted, can be a single quantised PNG or
   Cloud-Optimised GeoTIFF of North America at 0.05° (2,400 × 1,200 cells ≈ 2.9 MB raw at
   1 byte/cell, much smaller compressed).

**Honest limits:**
- VIIRS DNB senses about **500–900 nm** (NASA catalogue). White LEDs emit strongly in the blue near
  450 nm, which it largely misses. That 450 nm figure is physics knowledge rather than a source
  fetched here. Kyba et al. 2023 (Science, doi:10.1126/science.abq7781) found from 51,351 citizen
  observations that sky brightness rose about 7–10% a year in 2011–2022, while satellites show about
  2% a year. Their press material says the global night-imaging satellites "are not sensitive in the
  wavelength range of blue light". So **estimates are optimistic (too dark), increasingly so after
  LED conversions.**
- Falchi is a 2014–2015 snapshot and models zenith only, on clear nights, with standard
  atmosphere.
- Snow cover raises sky glow substantially. That is the Ontario winter case, and it is not modelled.
- Moonlight and aurora themselves are not in any of these datasets.

---

## 7. Licensing risks

| Item | Risk | If Aurora later has ads or subscriptions |
|---|---|---|
| Open-Meteo free API | Non-commercial only; IP rate limits; can block "without prior notice" | Need a paid plan (prices UNVERIFIED; Ensemble only in Professional), or self-host (AGPLv3 code; upstream CC BY, UKMO CC BY-SA), or move to ECCC/NOAA directly |
| Open-Meteo CC BY 4.0 | Attribution must be next to the data | Same |
| ECCC GeoMet/Datamart | Commercial OK; no SLA; WMS bulk tile retrieval prohibited; no implied endorsement | No change |
| NOAA (NWS API, GOES, NBM) | No SLA; NWS UA now, "API key in the future" | No change |
| MET Norway | UA plus contact mandatory; ≤20 req/s total; must not look like Yr/MET | CC BY 4.0; commercial use not explicitly addressed (UNVERIFIED) |
| Falchi 2016 atlas | **CC BY-NC 4.0** | **Must be replaced** by a VIIRS-derived model |
| lightpollutionmap.info | No reuse licence | Do not use tiles or data without written permission |
| Globe at Night | No licence found | Validation only |
| RainViewer | Personal/educational wording | Needs commercial terms |
| OpenWeatherMap | ODbL, commercial allowed, attribution, key exposure | OK within free quota |
| suncalc / astronomy-engine | BSD-2 / MIT | No change |

---

## 8. Open questions

1. Which Open-Meteo dataset name gives RDPS run metadata (`cmc_gem_rdps` meta.json was stale)?
2. Exact update cadence and native time step of each Open-Meteo ensemble (ECMWF ENS 6-hourly
   output? GEFS 3-hourly?). Values are hourly in the response, possibly interpolated.
3. Does "applied by IP addresses **and application**" mean browser-direct calls from many users are
   pooled? Worth asking Open-Meteo before choosing option B.
4. Open-Meteo paid plan prices, which are not on the pricing page.
5. North-American night-time cloud verification for HRDPS and HRRR (low stratus, lake-effect cloud).
   None was found. The app's own logging (section 4.6) may be the only practical answer.
6. GOES-19 ACM night-time skill over snow, and how far north the CONUS sector reaches over Canada.
7. Licence wording on the EOG VNL site and on the Globe at Night downloads.
8. Whether HRDPS low/mid/high cloud is available from ECCC directly. Open-Meteo returns it for
   `gem_hrdps_continental`; Datamart's HRDPS folder showed only `TCDC`.
9. Calibration of the effective-cloud weights, the moon cut-offs and the VIIRS→SQM proxy. All are
   heuristics until checked against observations.
