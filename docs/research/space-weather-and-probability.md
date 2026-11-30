# Space weather data and the aurora-visibility probability question

Research note for Aurora (phase 0). Scope: space-weather / aurora data sources, and how to estimate
"is a naked-eye aurora visible from place X during window [t_arrive, t_arrive + w]". Weather, cloud,
light pollution, routing and hosting are covered elsewhere and left out here.

**How this was checked.** Endpoints were fetched with `curl` on 2026-11-30 at about 01:43 UTC
(2026-11-29 evening, Ontario). Shapes below are trimmed copies of what came back. Docs pages were
read with a web fetcher. Papers were checked against abstracts, publisher records, or the PDF text
where noted. Anything not checked that way is marked **UNVERIFIED**.

---

## 1. Key findings

1. **No source gives "probability of a naked-eye sighting from this place at this time".** OVATION
   gives a model probability of aurora *overhead* at a 1-degree grid point, valid 30 to 90 minutes
   ahead. Kp forecasts give a planetary activity index per 3-hour UTC block, with no uncertainty
   attached. Turning either into ground visibility is our own modelling step and has to be labelled
   that way.
2. **For a 1 to 6 hour drive, the arrival time is usually beyond the L1 horizon.** The solar-wind
   lead time was about 50 minutes in the sample fetched (speed ~390 km/s). So OVATION and the
   real-time solar wind describe *now*, not arrival. For arrival-time estimates, the only forecast
   inputs are the SWPC 3-day Kp forecast (deterministic) and the GFZ ensemble Kp/Hp30 forecast.
3. **SWPC's own published verification shows weak day-ahead Kp skill.** For 2013 (the latest year
   published), SWPC's daily-max-Kp forecast had *negative* skill against climatology at days 1 to 3
   (-0.148, -0.123, -0.052), and the next-day mid-latitude storm-category probabilities scored
   RPS 0.198 against 0.195 for sample climatology. Short-term K5 (G1) warnings were much better:
   POD 0.84, FAR 0.51 in 2013.
4. **The GFZ ensemble forecast is the only probabilistic Kp-type feed found.** It is a 72-hour
   Kp (3-hour) and Hp30 (30-minute) forecast with quantiles, per-bin probabilities and the raw
   members (10 members in the file fetched). The "probabilities" are member fractions in steps of
   0.1, not calibrated probabilities.
5. **SWPC data surfaces changed in 2026.** `products/solar-wind/*.json` (plasma-7-day, mag-7-day, etc.)
   now return **404**. DSCOVR ingest has stopped; the primary L1 source is **SOLAR-1** (renamed
   SWFO-L1), with ACE as backup and IMAP I-ALiRT data also present. The SWPC "view line" was
   **removed in May 2026** from the experimental tonight/tomorrow product. Kp JSON products now use
   arrays of objects, not the older header-row arrays. Any client must tolerate this kind of churn.
6. **CORS:** SWPC services send `Access-Control-Allow-Origin: *` and `Cache-Control: max-age=60`, so a
   PWA can read them directly. GFZ endpoints sent no CORS header, so they need a proxy. Aurorasaurus's
   internal JSON sends `*`.
7. **Magnetic latitude matters more than geographic latitude.** AACGM-v2 at 110 km (computed with
   `aacgmv2` 2.7.1): Toronto 52.5, Algonquin Park 54.2, Sudbury 55.3, Timmins 57.2, Moosonee 59.9.
   A centred-dipole approximation (IGRF-14) is within ~0.8 deg in Ontario but off by 5.6 deg in London
   UK, so "design beyond North America" needs AACGM, not a dipole.
8. **Viewing geometry gives several degrees of reach.** Aurora with its lower border at 100 km, seen
   at 10 deg elevation, is about 460 km (4.2 deg) away. At 5 deg elevation it is about 690 km
   (6.2 deg). Red 630 nm emission at about 200 km is visible from farther away, but it is faint to
   the eye.
9. **The published OVATION view-line method is simple and empirical.** Case et al. (2016,
   Earth and Space Science) define the view line as the equatorward boundary where OVATION
   probability is at least 18%, minus 8 deg (geographic latitude). About 15% of positive citizen
   reports still fell equatorward of it.
10. **OVATION-Prime 2013 is biased as a probability forecast.** Mooney et al. (2021, Space Weather)
    found ROC 0.82 for oval location, worse on the dayside (0.59) and at Kp 8 (0.55). As a
    probability forecast it under-predicts aurora occurrence by a factor of 1.1 to 6, and
    probabilities above 90% are over-predicted.
11. **Aurorasaurus holds outcome data with negative reports.** Its site JSON (`/web-obs/list`) carries
    `see_aurora: true/false`, location, and time window, and listed 45,083 reports. It is
    undocumented, with no published API terms, so we need permission before relying on it.
12. **NOAA's G-scale table is the only verified Kp-to-visibility latitude mapping found.** Kp 6 is
    "seen as low as" 55 deg geomagnetic, Kp 7 50, Kp 8 45, Kp 9 40. Those are "has been seen as
    low as" extremes, not typical or naked-eye thresholds.
13. **Recommendation for v1:** compute decomposed, provenance-tagged components and show tiers
    ("activity likely / possible / unlikely to reach your horizon"), not a single percentage. Log
    every forecast plus an outcome report from day one, so the tiers can be calibrated later.

---

## 2. Sources table

| # | Source | URL | Format | Cadence (observed) | Horizon | Resolution | Terms | CORS |
|---|---|---|---|---|---|---|---|---|
| 1 | SWPC OVATION aurora | `https://services.swpc.noaa.gov/json/ovation_aurora_latest.json` | JSON (~900 KB) | 5 min (`Last-Modified` 01:41:44) | Forecast Time minus Observation Time = 65 min in sample; SWPC says 30–90 min | 1 deg x 1 deg geographic, 360 x 181 | US Gov; terms page not found (see 4.13) | `*` |
| 2 | SWPC Hemispheric Power | `https://services.swpc.noaa.gov/text/aurora-nowcast-hemi-power.txt` | text table | 5 min | ~61 min (obs to forecast) | per hemisphere | as above | `*` (assumed same server; header not captured) |
| 3 | OVATION 24 h image index | `https://services.swpc.noaa.gov/products/animations/ovation_north_24h.json` | JSON list of JPG URLs | 5 min | n/a (images) | image | as above | `*` |
| 4 | Kp 1-minute estimate | `https://services.swpc.noaa.gov/json/planetary_k_index_1m.json` | JSON | 1 min | nowcast, last ~6 h | planetary | as above | `*` |
| 5 | Kp 3-hour observed | `https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json` | JSON | per 3-h block | last 7 days | planetary, 3 h | as above | `*` |
| 6 | Kp observed + forecast | `https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json` | JSON | issue ~ 00/12 UTC (UNVERIFIED cadence) | to end of day 3 | planetary, 3 h | as above | `*` |
| 7 | 3-Day Forecast | `https://services.swpc.noaa.gov/text/3-day-forecast.txt` | text | issued 0030 UTC in sample; 2x daily (UNVERIFIED) | 3 UTC days | 3 h | as above | `*` |
| 8 | 3-Day Geomag Forecast | `https://services.swpc.noaa.gov/text/3-day-geomag-forecast.txt` | text | issued 2205 UTC | 3 days | daily probs + 3 h Kp | as above | `*` |
| 9 | 3-day predictions (daypre) | `https://services.swpc.noaa.gov/text/3-day-solar-geomag-predictions.txt` | text | issued 2200 UTC | 3 days | mid/high-lat K per 3 h, daily probs | as above | `*` |
| 10 | 27-day outlook | `https://services.swpc.noaa.gov/text/27-day-outlook.txt` | text | weekly (issued Nov 23) | 27 days | daily largest Kp | as above | `*` |
| 11 | 45-day Ap/F10.7 | `https://services.swpc.noaa.gov/json/45-day-forecast.json` (+ `.txt`) | JSON/text | daily | 45 days | daily Ap | as above | `*` |
| 12 | Alerts/watches/warnings | `https://services.swpc.noaa.gov/products/alerts.json` | JSON, free-text `message` | event-driven | watches up to 3 days | n/a | as above | `*` |
| 13 | NOAA scales now/forecast | `https://services.swpc.noaa.gov/products/noaa-scales.json` | JSON | ~5 min | today + 3 days | G level only | as above | `*` |
| 14 | RTSW magnetometer | `https://services.swpc.noaa.gov/json/rtsw/rtsw_mag_1m.json` | JSON (1.5 MB) | 1 min | ~24 h history, all sources | 1 min | as above | `*` |
| 15 | RTSW plasma | `https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json` | JSON (2.7 MB) | 1 min | ~24 h | 1 min | as above | `*` |
| 16 | RTSW summary | `https://services.swpc.noaa.gov/products/summary/solar-wind-mag-field.json`, `.../solar-wind-speed.json` | JSON (~60 B) | 1 min | latest only | n/a | as above | `*` (assumed) |
| 17 | Propagated solar wind | `https://services.swpc.noaa.gov/products/geospace/propagated-solar-wind-1-hour.json` | JSON (header-row arrays) | 1 min | adds `propagated_time_tag` (~50 min ahead in sample) | 1 min | as above | `*` (assumed) |
| 18 | Geospace model Kp | `https://services.swpc.noaa.gov/json/geospace/geospace_pred_est_kp_1_hour.json` | JSON | 1 min | ~45 min past last obs in sample | planetary | as above | `*` (assumed) |
| 19 | WSA-Enlil at Earth | `https://services.swpc.noaa.gov/json/enlil_time_series.json` | JSON (1.5 MB) | per model run | ~6 days ahead in sample (to 2026-12-05) | ~hourly; no usable Bz | as above | `*` (assumed) |
| 20 | GFZ Kp/Hp30/Hp60 nowcast | `https://kp.gfz.de/app/json/?start=..&end=..&index=Hp30` | JSON | Hp30 to 01:00 UTC at 01:45 fetch | nowcast/history | 30 min / 1 h / 3 h | `meta.license: "CC BY 4.0"` | none (proxy needed) |
| 21 | GFZ Kp ensemble forecast | `https://spaceweather.gfz.de/fileadmin/Kp-Forecast/CSV/kp_product_file_FORECAST_PAGER_SWIFT_LAST.json` (+ `.csv`) | JSON/CSV | hourly? (UNVERIFIED) | 72 h | 3 h, 10 members | disclaimer "as-is"; licence UNVERIFIED | not checked |
| 22 | GFZ Hp30 ensemble forecast | `https://spaceweather.gfz.de/fileadmin/SW-Monitor/hp30_product_file_FORECAST_HP30_SWIFT_DRIVEN_LAST.json` | JSON/CSV | `Last-Modified` 01:06 UTC | 72 h (145 rows) | 30 min, 10 members | as above | none |
| 23 | NRCan CSWFC regional forecast | `https://www.spaceweather.gc.ca/forecast-prevision/short-court/regional/sr-1-en.php?region=ott&...` | HTML only | 15 min (page says) | 0–3 h and 3–6 h | 7 Canadian regions, Khr level | Canada.ca terms; OGL UNVERIFIED | n/a (scrape) |
| 24 | UAF GI aurora forecast | `https://www.gi.alaska.edu/monitors/aurora-forecast` | HTML; re-displays SWPC | daily ~noon UTC | 3 days / 27 days | Kp | no stated terms | n/a |
| 25 | Aurorasaurus observations | `https://www.aurorasaurus.org/web-obs/list?page_size=N` | JSON, paged | real time | outcome data | point reports | **undocumented**, no API terms found | `*` |
| 26 | SuperMAG | `https://supermag.jhuapl.edu/` | registered download | n/a | outcome/activity data | stations | fair use, **no redistribution** | n/a |
| 27 | CARISMA (GO Canada) | `https://www.carisma.ca/carisma-data-repository` | files, realtime plots | realtime plots | activity data | stations | open, acknowledgement required | n/a |
| 28 | AUTUMNX | `https://autumn.athabascau.ca/` | — | — | — | — | **UNVERIFIED** (timed out) | — |

---

## 3. Per-source details

### 3.1 NOAA SWPC OVATION (sources 1–3)

- **Model.** OVATION Prime by P. Newell (JHU/APL); the SWPC product page says SWPC put a new version
  into operations in 2020, "dubbed OVATION 2020". The 2013 extension used TIMED/GUVI data to reach
  Kp 8–9; the original DMSP-only model "was only reliable to Kp of 7" (SWPC page).
- **Inputs.** Solar-wind velocity and IMF at L1. When those are "contaminated or unavailable", SWPC
  falls back to a Kp-driven estimate and then "there is no forecast lead time" (product page). The
  JSON does not say which mode produced a given file. **Risk:** we cannot tell a true 30–90 min
  forecast from a Kp-driven nowcast.
- **What the number means.** SWPC: "An estimate of aurora viewing probability can be derived by
  assuming a linear relationship to the intensity of the aurora", validated against Polar UVI. So
  the value is a model-derived probability of aurora at that grid cell (overhead), scaled from
  precipitating energy flux. It is **not** the probability that someone on the ground at that cell, or
  south of it, sees aurora. It knows nothing of cloud, moon, light pollution or eye sensitivity.
  Values seen: 0–22 in quiet conditions (Kp ~1).
- **Grid.** `coordinates` is `[lon 0..359, lat -90..90, value]`, 65,160 points (360 x 181), 1 deg,
  **geographic** coordinates. Case et al. (2016) describe an older ASCII format at 0.35 deg
  (1024 x 512); the current JSON is 1 deg.
- **Horizon.** In the sample, `Observation Time` 01:37Z and `Forecast Time` 02:42Z (65 min). The
  hemispheric-power text says "Timestamp is the valid time of a 30 minute forecast" but its rows
  show ~61 min between observation and forecast. The labelling is inconsistent, so read the times
  from the data, not from the product name.
- **Sample (trimmed):**

```json
{"Observation Time": "2026-11-30T01:37:00Z", "Forecast Time": "2026-11-30T02:42:00Z",
 "Data Format": "[Longitude, Latitude, Aurora]", "type": "MultiPoint",
 "coordinates": [[0,-90,2],[0,-89,0],[0,-88,3], "... 65160 points ...", [359,90,0]]}
```

  Column at lon 280 (80 W) in quiet conditions: lat 50 → 1, 54 → 7, 58 → 15, 60 → 16, 64 → 10.

- **View line.** SWPC's experimental "Aurora – Tonight and Tomorrow Night" page says: "In May 2026,
  the viewline was removed from this [still experimental] product." The product is still
  "based on the OVATION model and uses the maximum forecast geomagnetic activity (Kp) between 6pm
  and 6am US Central Time" from the 3-day forecast. Images are at
  `https://services.swpc.noaa.gov/experimental/images/aurora_dashboard/tonights_static_viewline_forecast.png`
  and `tomorrow_nights_...png`, updated 01:44 UTC in the listing. No JSON for that product was found.
  SWPC's own former view-line derivation is **UNVERIFIED**. The published method I could verify is
  Aurorasaurus's (section 4.4).

### 3.2 Kp: observed, estimated, forecast (sources 4–11)

- **1-minute estimated Kp.** About 6 h of rows:
  `{"time_tag":"2026-11-30T01:38:00","kp_index":0,"estimated_kp":0.0,"kp":"0Z"}`. Useful as "now".
- **3-hour observed Kp.** 7 days, objects:
  `{"time_tag":"2026-11-29T21:00:00","Kp":1.67,"a_running":6,"station_count":8}`.
- **Kp forecast JSON.** 73 rows mixing observed and predicted:
  `{"time_tag":"2026-12-02T21:00:00","kp":1.67,"observed":"predicted","noaa_scale":null}`.
  The sample had 55 `observed` and 17 `predicted` rows. **There is no uncertainty field.** The older
  format was arrays with a header row, so a parser must handle both or fail loudly.
- **3-day forecast text.** The same Kp grid, plus "greatest expected 3 hr Kp" and a rationale. No
  probability for Kp itself.
- **Probabilistic info that does exist (daily, coarse).** `3-day-geomag-forecast.txt`:
  `Active 20/10/10, Minor storm 05/01/01, Moderate 01/01/01, Strong-Extreme 01/01/01` (%, per UTC
  day). `3-day-solar-geomag-predictions.txt` splits this into middle latitudes
  (`Mid/Active 15 10 10`, `Mid/Minor_Storm 5 1 1`) and high latitudes (`High/Minor_Storm 25 20 20`,
  `High/Major-Severe_Storm 25 10 10`). It also gives predicted local K per 3 h for mid and high
  latitude. **Inconsistency observed:** "Active" was 20% in one file and 15% (mid-lat) in the
  other, issued 5 minutes apart. Per SWPC's verification page, the categories use the day's highest
  K: Active = K4, Minor = K5, Major-Severe = K6–9. Mid-latitude is verified at Fredericksburg, VA,
  and high latitude at College, AK.
- **27-day outlook.** Daily "Largest Kp", issued weekly. It is recurrence-based (27-day solar
  rotation; method UNVERIFIED). Use it only as "worth watching" context, never as a probability.
- **45-day Ap.** Daily Ap only. Not useful for an arrival-time estimate.
- **Hp30/Hp60 (GFZ).** Open-ended (not capped at 9) Kp-like indices at 30 and 60 min.
  `https://kp.gfz.de/app/json/?start=2026-11-29T00:00:00Z&end=2026-11-30T03:00:00Z&index=Hp30`
  returned `{"Hp30":[4.0,3.333,...],"datetime":[...],"meta":{"license":"CC BY 4.0","source":"GFZ Potsdam"}}`.
  The latest value was for 01:00Z when fetched at 01:45Z. The old host `kp.gfz-potsdam.de` 301s to
  `kp.gfz.de`. Kp from GFZ carries `status` (`pre` in sample; `def` = definitive).
- **NOAA and GFZ Kp differ.** For 2026-11-29 00Z: NOAA 3.00, GFZ 3.333; 03Z: 3.67 vs 3.667;
  12Z: 3.00 vs 2.667. A search result cites SWPC and GFZ Kp disagreeing on 81 days in the first ten
  months of 2016 (secondary source, not checked in the original). Pick one "truth" series for
  calibration and stick to it. GFZ is the official Kp producer (Matzka et al., 2021).

### 3.3 GFZ ensemble forecasts (sources 21–22)

README (`https://spaceweather.gfz.de/fileadmin/SW-Monitor/README.rst`): columns are time
(`dd-mm-yyyy HH:MM`), minimum, 0.25-quantile, median, 0.75-quantile, maximum, `prob 4-5`,
`prob 5-6`, `prob 6-7`, `prob 7-8`, `prob >= 8`, then members. The README says "The number of ensemble
members currently varies between 12 and 20", but **both files fetched had 10 members**. Drivers: a
neural network trained on OMNI data, fed with ACE real-time data and the SWIFT ensemble
solar-wind forecast at L1 (product page). Sample, Hp30 file, last row (72 h ahead):

```json
{"Time (UTC)": "03-12-2026 00:00", "minimum": 0.666666, "0.25-quantile": 1.333333,
 "median": 1.666666, "0.75-quantile": 2.333333, "maximum": 5.666666,
 "prob 4-5": 0.1, "prob 5-6": 0.1, "prob 6-7": 0.0, "prob 7-8": 0.0, "prob >= 8": 0.0,
 "hp30_0": 5.666666, "hp30_1": 1.0, "...": "...", "hp30_9": 2.333333}
```

The JSON is pandas "column-oriented" (`{"col": {"0": v, "1": v}}`). Kp CSV first rows:
`30-11-2026 03:00,2.0,2.0,2.0,2.0,4.0,0.1,0.0,...`. **Caveats:** the probabilities are member
fractions (resolution 0.1), so they are not calibrated. No published verification of this product
was found (UNVERIFIED). The product depends on ACE, which SWPC now treats as backup. No CORS header.
The licence for these forecast files is not stated beyond an "as-is" disclaimer (UNVERIFIED).

### 3.4 Solar wind / IMF at L1 (sources 14–18)

- **Status change.** SWPC news (published 2026-06-30): "the ingest and processing of DSCOVR data has
  been stopped" and "SOLAR-1 now serves as the primary solar wind source with ACE as our backup
  until IMAP I-ALiRT has 24/7 coverage." SOLAR-1 is SWFO-L1, which reached L1 on 2026-01-23 (NESDIS,
  via search result). The legacy `https://services.swpc.noaa.gov/products/solar-wind/plasma-7-day.json`,
  `mag-7-day.json`, `plasma-2-hour.json` and `mag-2-hour.json` all returned **HTTP 404**.
- **RTSW JSON.** It contains all sources, newest first, with an `active` flag. Last 24 h counts:
  mag `SOLAR1/active` 1439, `ACE/inactive` 1331, `IMAP/inactive` 1098. **Filter on `active: true`**,
  or you will mix spacecraft.

```json
{"time_tag":"2026-11-30T01:41:00","active":true,"source":"SOLAR1","bt":1.66,
 "bx_gsm":-0.56,"by_gsm":1.15,"bz_gsm":0.98,"overall_quality":0, "...": "..."}
{"time_tag":"2026-11-30T01:38:00","active":true,"source":"SOLAR1","proton_speed":389.7,
 "proton_density":2.11,"proton_temperature":151027,"overall_quality":0, "...": "..."}
```

- **Lead time.** `propagated-solar-wind-1-hour.json` gives `time_tag` 01:38:00Z and
  `propagated_time_tag` 02:30:01Z at 389.7 km/s, which is **52 min**. Lead time scales with
  ~1.5e6 km / v: about 60 min at 400 km/s and about 30 min at 800 km/s (storm speeds), and less
  for a fast CME. This is the whole forecast horizon for Bz-driven activity.
- **Bz.** Sustained southward Bz (negative `bz_gsm`) is the main driver of activity. It is not
  forecastable beyond the L1 lead time: Enlil's output in `enlil_time_series.json` has
  `b_theta` ≈ 0 and only density, speed and polarity, which suits CME/stream arrival timing, not
  Bz.
- **Geospace model Kp** (`geospace_pred_est_kp_1_hour.json`): `{"model_prediction_time":"2026-11-30T02:26:00Z","k":1.333}`.
  This is a physics-based (SWMF Geospace) Kp estimate about 45 min ahead of the latest observation.
  Model identity is from the directory name and SWPC's general product line (UNVERIFIED in docs).

### 3.5 Alerts and G-scale (sources 12–13)

`alerts.json` is an array of `{"product_id","issue_datetime","message"}`. The sample held 58 items
from 2026-10-31 to 2026-11-29. Codes seen: `WATA20` (G1 watch), `WARK04/05/06` (K warnings),
`ALTK04/05/06` (K alerts), `ALTEF3`, `ALTTP2/4`. The message is free text with CRLF and LF mixed:
parse `Space Weather Message Code`, `Valid From/To`, `NOAA Scale`, and per-day watch levels
(`Nov 26:  G1 (Minor)`). K-warning messages include "Area of impact primarily poleward of 60 degrees
Geomagnetic Latitude" and aurora wording ("northern Michigan and Maine"). `noaa-scales.json` keys
`-1, 0, 1, 2, 3` give the current and forecast G level, but `G` has no probability field.

### 3.6 Canadian Space Weather Forecast Centre (source 23)

The regional page for Eastern North America (`region=ott`) showed "issued at 2026-11-30 (334) 01:32 UT"
with Khr levels mapped to words: 1–2 quiet, 3 unsettled, 4 active, 5–6 stormy, 7–9 major storm. It
gives a "Status last hour" column and forecasts for 0–3 h and 3–6 h, and the description says it is
"updated every fifteen minutes". Seven regions: Eastern North America, Southern Prairies,
South Western Canada, Northern Prairies, Eastern/Central/Western Auroral. **No JSON, XML or RSS link
was found in the page.** Use would mean HTML scraping (fragile). Licence beyond the Canada.ca terms
link is **UNVERIFIED**. This is the most relevant regional product for Ontario, and it covers 0–6 h,
which overlaps the drive window.

### 3.7 UAF Geophysical Institute (source 24)

The page re-displays SWPC products (OVATION animation, 3-day Kp, 27-day outlook) and says it is
refreshed daily around noon UTC. It is not an independent model, and no documented feed or terms
were found. **No reason to integrate it.**

### 3.8 Outcome data for calibration (sources 25–28)

- **Aurorasaurus.** The front-end bundle calls `GET /web-obs/list` (page size 200 in the code). One
  fetch returned `count: 45083` and records like:

```json
{"id":"7079","see_aurora":true,"colors":["gree","red"],"types":["patc"],"activities":"quie",
 "location":{"longitude":-87.38,"latitude":44.50},"address_country":"United States",
 "address_state":"WI","time_start":"1999-04-17T01:00:00Z","time_end":"1999-04-17T01:00:00Z",
 "timestamp":"2018-03-17T19:58:08Z","valid":true,"verified":null,"sky":null}
```

  `see_aurora:false` (negative reports) exist, and `sky` codes appear (`"brig"`). Records include
  backfilled historical sightings (a 1989 one entered in 2026), so filter on `time_start`. **No API
  docs or data-use terms found.** The privacy page returned an empty body in my fetch. A 2018 dataset
  is on Zenodo (doi 10.5281/zenodo.1255196, described by Kosar et al. 2018); a CC BY licence for it is
  reported by one listing, UNVERIFIED. **Action: ask the Aurorasaurus team
  (via the contact listed on their site) before using the live endpoint.**
- **SuperMAG.** Rules of the road: data "are provided under the limitations of 'fair use' and cannot
  be redistributed", acknowledgement required, registration for download. Fine for offline
  calibration research. **Not** usable as a live feed shown to users.
- **CARISMA (GO Canada).** "The data are open to all scientists and the public"; acknowledgement and
  citation required. It has realtime plots and the Canadian auroral indices. Programmatic
  near-real-time access is UNVERIFIED.
- **AUTUMNX** (Athabasca U.): the site timed out. **UNVERIFIED.**
- **All-sky cameras / webcams.** Not researched to endpoint level here (UNVERIFIED). Candidates to
  check later: THEMIS ASI (archive), Athabasca/Yellowknife cameras, explore.org (UAF embeds it),
  Ontario observatories. Cameras are far more sensitive than eyes, so camera "yes" does not mean
  naked-eye "yes".

---

## 4. Methodology findings

### 4.1 Magnetic latitude

- **AACGM-v2** (Shepherd, 2014, "Altitude-adjusted corrected geomagnetic coordinates: Definition and
  functional approximations", JGR Space Physics 119, doi:10.1002/2014JA020264; citation from memory,
  library verified by use) is the standard frame for oval boundaries. There is a Python/C package
  (`aacgmv2`); no maintained JS port is known (UNVERIFIED). Options for a PWA: precompute a 1-degree
  geographic-to-AACGM lookup grid server-side or at build time (one array, a few hundred KB), and
  refresh it yearly.
- **Dipole approximation.** The pole computed from IGRF-14 (fetched `igrf14coeffs.txt`; g10 = -29350.0,
  g11 = -1410.3, h11 = 4545.5 at 2025.0, with SV) is 80.87 N, 72.84 W for late 2026. Results:

| Place | Geographic | Dipole mlat | AACGM-v2 mlat (110 km) | MLT at 03 UT |
|---|---|---|---|---|
| Windsor | 42.3 N | 51.3 | 51.5 | 21.8 |
| Toronto | 43.65 N | 52.7 | 52.5 | 22.1 |
| Ottawa | 45.4 N | 54.5 | 53.7 | 22.5 |
| Algonquin PP | 45.55 N | 54.6 | 54.2 | 22.2 |
| Sudbury | 46.5 N | 55.5 | 55.3 | 22.0 |
| Timmins | 48.5 N | 57.5 | 57.2 | 22.0 |
| Thunder Bay | 48.4 N | 57.1 | 57.5 | 21.2 |
| Moosonee | 51.3 N | 60.3 | 59.9 | 22.0 |
| Minneapolis | 45.0 N | 53.4 | 54.2 | 20.8 |
| Calgary | 51.05 N | 57.4 | 57.7 | 18.9 |
| London UK | 51.5 N | 53.3 | **47.7** | 3.4 |
| Tromsø | 69.65 N | 67.5 | 67.3 | 4.9 |

  The dipole is good to under 1 deg in Ontario and wrong by about 6 deg in western Europe.
  **Recommendation: AACGM from the start**, since the cost is one lookup table.
- **Magnetic local time.** Ontario's magnetic midnight is close to local clock midnight
  (MLT ~22 at 22:00 EST). The oval reaches farthest equatorward in the pre-midnight to midnight
  sector, so viewing windows around 22:00–02:00 local are favoured. Substorm timing is not
  forecastable beyond the L1 lead time.

### 4.2 Viewing geometry

Ground distance from an observer to the foot point of aurora at height h, seen at elevation e
(spherical Earth, R = 6371 km, no refraction): `theta = acos(R cos e / (R + h)) - e`.

| h (km) | e = 0 deg | 5 deg | 10 deg | 15 deg | 20 deg |
|---|---|---|---|---|---|
| 100 (green lower border) | 1121 km / 10.1 deg | 694 / 6.2 | 463 / 4.2 | 335 / 3.0 | 256 / 2.3 |
| 150 | 1369 / 12.3 | 920 / 8.3 | 646 / 5.8 | 480 / 4.3 | 373 / 3.4 |
| 200 (red 630 nm) | 1576 / 14.2 | 1113 / 10.0 | 810 / 7.3 | 614 / 5.5 | 483 / 4.3 |

The degrees are great-circle degrees, roughly the same as degrees of magnetic latitude when looking
magnetic north. Realistic naked-eye viewing over haze and treelines needs e ≈ 5–10 deg, so the reach
is about **4–6 deg** equatorward of the visible oval's edge for green aurora. That is consistent
with Case et al.'s empirical 8 deg, which is measured from an 18% probability contour, not from the
visible edge. SWPC's page claim of "as much as 1000 km away when the aurora is bright" matches the
h = 100 km, low-elevation end.

### 4.3 Kp → oval boundary / visibility relationships

- **NOAA Space Weather Scales** (verified on `https://www.spaceweather.gov/noaa-scales-explanation`):
  G2/Kp 6 "seen as low as New York and Idaho (typically 55 deg geomagnetic lat.)"; G3/Kp 7 50 deg;
  G4/Kp 8 (incl. 9-) 45 deg; G5/Kp 9 40 deg. G1/Kp 5 gives no latitude ("northern Michigan and
  Maine"). These fit `mlat_seen ≈ 85 - 5*Kp` for Kp 6–9, but they are "has been seen as low as"
  statements: extremes, coordinate system unstated (probably dipole), and the eye-vs-camera
  question is unstated. **Using this as typical visibility would be optimistic.**
- **Starkov (1994)**, "Mathematical model of the auroral boundaries", Geomagnetism and Aeronomy 34
  (citation from memory). It fits equatorward and poleward boundaries as functions of AL/Kp and MLT,
  and is used by the UNIS/KHO forecast service. **Coefficients not verified here**: the full text of
  Sigernes et al. 2011 returned 403. Get them from the paper before implementing.
- **Zhang & Paxton (2008)**, "A model of the auroral oval and precipitation from TIMED/GUVI", JASTP
  (citation from memory). Kp-parameterised oval from GUVI. Sigernes et al. (2011), "Two methods to
  forecast auroral displays", J. Space Weather Space Clim. 1, A03, doi:10.1051/swsc/2011003
  (verified via publisher record) compared the two and found Zhang & Paxton ovals wider. "The
  equatorward border of the diffuse aurora is well defined by both methods on the nightside for
  Kp ≤ 7"; the dayside differs.
- **Carbary (2005)**, "A Kp-based model of auroral boundaries", Space Weather 3,
  doi:10.1029/2005SW000162 (verified via abstract). Boundaries are linear in Kp per MLT from Polar
  UVI, with coefficients tabulated (not retrieved). The UV peak moves about 1 deg per Kp step. Fits are
  "surprisingly good for Kp < 6" and degrade at high Kp.
- **Conflict to resolve.** NOAA's ~5 deg per Kp (visibility extremes) and Carbary's ~1 deg per Kp (UV
  peak) describe different things. The equatorward-boundary slope in the boundary models (from
  memory, about 1.5–2 deg per Kp on the nightside; UNVERIFIED) sits between them. The v1 mapping
  must come from a cited boundary model plus the geometry in 4.2, not from the NOAA table alone.

### 4.4 OVATION → ground view line (Case et al.)

Case, Kingman & MacDonald (2016), "A real-time hybrid aurora alert system: Combining citizen science
reports with an auroral oval model", Earth and Space Science, doi:10.1002/2016EA000167 (PDF text
read). `phi_VL = phi_EB ± 8`, where phi_EB is "the lowest latitude at which the probability of
visible aurora is at least 18%", recomputed every 15 min and clipped at the day/night terminator.
The constants come from Case, MacDonald & Viereck (2016), "Using citizen science reports to define the
equatorial extent of auroral visibility", Space Weather 14, 198–209, doi:10.1002/2015SW001320.
Results from November 2015 to April 2016: 630 positive and 564 negative direct reports plus 1580
verified tweets. "Approximately 15% of the positive reports and verified tweets were recorded
equatorward of the view line." That was calibrated on OP10, not today's OVATION 2020, and in
geographic latitude, so it **would need re-checking** against the current model. It is still the
best documented nowcast recipe.

### 4.5 Naked eye vs camera

- The IBC scale is tied to 557.7 nm intensity: IBC I = 1 kR ("faint, brightness of the Milky Way. No
  colour apparent", per Australian BoM), II = 10 kR, III = 100 kR, IV = 1000 kR. I found **no
  verified kR threshold for naked-eye detection** (UNVERIFIED). It depends on dark adaptation, sky
  background (moon, light pollution, which another agent covers) and elevation (extinction near
  the horizon).
- Practical consequence: at sub-auroral latitudes, aurora is usually low on the horizon, often red,
  and near threshold. Phone cameras with multi-second exposures record it when eyes see grey or
  nothing. Many "sightings" at Toronto latitudes are camera detections. Outcome data must record
  **eye vs camera** separately, or calibration will be biased toward "visible".
- STEVE and SAR arcs are sub-auroral phenomena not represented by OVATION. They are out of scope
  for v1 but are a source of real sightings the model will "miss".

### 4.6 Published skill / verification

| Study | What was verified | Result |
|---|---|---|
| Machol et al. 2012, "Evaluation of OVATION Prime as a forecast model for visible aurorae", Space Weather 10, S03005, doi:10.1029/2011SW000746 | OP-2010 vs Polar UVI, binary events | 77% overall, 86% at ~1 h lead, from a 2012 conference deck via search (**UNVERIFIED** against the paper) |
| Mooney et al. 2021, "Evaluating auroral forecasts against satellite observations", Space Weather 19(8), doi:10.1029/2020SW002688 | OP-2013 (Met Office) vs IMAGE FUV 2000–2002 | ROC 0.82 overall; 0.59 dayside; 0.55 at Kp 8; under-predicts occurrence ×1.1–6; >90% probabilities over-predicted (abstract via search) |
| Mooney et al. 2024, JGR Space Physics 129, e2023JA031478 | OP-2013 by Kp level | Equatorward edge good and better at higher Kp; poleward edge poor; numbers not retrieved |
| SWPC "Max Kp and GPRA" (2013) | Daily max Kp, days 1–3 | Skill vs climatology -0.148 / -0.123 / -0.052; mean forecast 3.01/2.94/2.73 vs observed 2.53 (over-forecast) |
| SWPC "Activity Category" (2013) | Next-day mid-lat category probabilities | RPS 0.198 vs sample-climatology 0.195; Minor-storm discrimination 0.020. 2012 was better (Minor discrimination 0.072) |
| SWPC "G1 (K5) Warnings" 2011–2013 | Short-term warnings | 2013: POD 0.84, FAR 0.51, HSS 0.61; 2012: POD 1.00, FAR 0.35 |
| Sharpe & Murray 2017, Space Weather 15, 1383–1395, doi:10.1002/2017SW001683 | Met Office 4-day storm probabilities vs GFZ Kp | Discriminatory skill (ROC), but over-forecast, and struggles to beat the reference over rolling 12 months |

SWPC's verification pages stop at 2013. No newer SWPC Kp-forecast verification was found. A 2026
Space Weather Workshop abstract (Jordan & Berger) announces one, with no results yet. GFZ ensemble
verification: not found (UNVERIFIED).

---

## 5. Honest probability structure

### 5.1 Why the naive product fails

`P(see) = P(activity) x P(clear) x P(dark)` fails for three reasons. Independence between
geomagnetic activity and tropospheric cloud is **physically reasonable**, so independence is not
the main flaw.

1. **The inputs are not probabilities.** Kp forecasts are point values. OVATION values are
   overhead-aurora probabilities with known bias (4.6). A "P(activity)" made from them is a score
   until it is calibrated.
2. **Darkness is not a probability.** Sun and moon geometry is deterministic. It is a gate or a
   modifier, not a factor to multiply.
3. **The event is "at least one sighting in a window".** Activity in consecutive 30-min slots is
   strongly autocorrelated, and so is cloud. Multiplying per-slot probabilities, or taking
   1 - Π(1 - p), over-counts. The window probability must be modelled directly or from correlated
   ensembles.
4. Visibility given activity also depends on horizon elevation, moon and light pollution together.
   These interact; they do not multiply cleanly.

### 5.2 Proposed decomposition (each part carries its own provenance)

| Component | v1 source | Type | Honest label |
|---|---|---|---|
| A. Required activity for this site: Kp_req(mlat_AACGM, horizon elevation) | Boundary model (Starkov or Zhang–Paxton coefficients, once verified) + 4.2 geometry | Deterministic physics/empirics | "Model estimate" |
| B. Forecast activity during window | t_arrive − now ≤ ~45 min: OVATION and propagated L1. ≤ 72 h: SWPC Kp forecast blocks, GFZ ensemble Kp/Hp30. > 72 h: 27-day outlook only | Mixed | "Forecast (NOAA/GFZ), uncalibrated for this use" |
| C. Exceedance: does B reach A in the window? | v1: GFZ member count reaching Kp_req ("3 of 10 model runs"), plus SWPC point Kp vs Kp_req margin | Ensemble frequency, not probability | "x of N model runs" |
| D. Dark enough | Sun altitude < −12 deg (or −18 deg), moon phase/altitude: computed | Deterministic | "Computed" |
| E. Sky clear | Weather agent | Its own provenance | (other doc) |
| F. Eye vs camera | Not modelled in v1 | — | Explicit caveat text |

Output in v1: **tiers**, each traceable to components. For example:

- "Activity: unlikely to reach your horizon (SWPC Kp 2.7 vs ~6 needed at your site; 0 of 10 GFZ runs)"
- "Dark: yes, 22:10–05:40"
- "Sky: see weather"

Plus a banner: **"Experimental heuristic — not a calibrated probability."**

### 5.3 Decision: what number, if any, to show (options, not decided)

| Option | For | Against |
|---|---|---|
| A. No percentage until calibrated; tiers + components only | Most honest; matches the "never dress up a score" rule | Less "sticky"; users may want one number |
| B. Show a percentage labelled "uncalibrated score" | Familiar UX | Users read any % as a probability; hard to retract later |
| C. Show ensemble counts ("3 of 10 runs") and SWPC's own daily storm probabilities verbatim, with their source | Honest frequencies from named sources; no invented maths | GFZ has 10 members and ACE dependency; SWPC probabilities are daily and regional (Fredericksburg/College), not site-specific |

Recommendation: **A + C** for v1. Move to a calibrated percentage only once 6.2's metrics exist.

### 5.4 Lead-time regimes and uncertainty growth

- **0 to ~45–60 min (L1 nowcast).** OVATION / propagated wind. Best skill, but substorms make
  minute-scale changes. Only useful if the user is already near the site.
- **1 h to 72 h.** No Bz knowledge. Skill comes from recognising CME arrivals and high-speed
  streams. SWPC Kp per 3-h block has no spread. GFZ gives a spread, and in the sample the Hp30 spread
  widened with lead time (row 0 all members 2.33; at +72 h, 0.67–5.67). SWPC's 2013 day-1 to day-3
  max-Kp skill was ≤ 0 against climatology. **Treat 3-h block timing as ± one block at best**; CME
  arrival-time errors are commonly quoted as about ±10 h (UNVERIFIED here).
- **> 3 days.** 27-day recurrence context only.

---

## 6. What needs future data

### 6.1 Outcome collection (start in v1)

- **In-app reports** at the destination: seen by eye (y/n), seen on camera (y/n), sky clear fraction,
  moon visible, time span, horizon obstruction, and location (coarsened; privacy is covered
  elsewhere). **Negative reports matter as much as positive ones** (Case et al.).
- **Forecast log.** For every estimate shown, store the inputs (product timestamps, Kp blocks, GFZ
  members, OVATION boundary, mlat, lead time) so verification can be replayed.
- **External positives/negatives.** Aurorasaurus (after permission), CARISMA/SuperMAG for activity
  truth (offline research only for SuperMAG), all-sky cameras (catalogue needed).
- **Truth for activity.** GFZ definitive Kp/Hp30 (CC BY 4.0) as the reference series.

### 6.2 Verification metrics

- **Brier score** and **Brier skill score** against climatology (base rate by mlat band, month, and
  moon) and against persistence (current Kp carried forward).
- **Reliability diagram** per lead-time bin (0–1 h, 1–3 h, 3–6 h, 6–24 h, 1–3 d). **ROC AUC** for
  discrimination. **CRPS** for the Kp/Hp30 ensemble itself.
- **Stratify** by eye vs camera, mlat band, and storm vs non-storm.
- **Sample size reality.** Per the NOAA scales, G3 (Kp 7) occurs on about 130 days per cycle, and
  G4–G5 on about 64 more. Toronto
  latitudes need roughly Kp 6–7, so event counts at one site are tiny. Calibrate on a pooled
  variable instead, such as "site mlat minus model view-line mlat", across all sites. Expect
  **years** of data before honest site-level probabilities are possible.

---

## 7. Open risks

1. **Endpoint churn.** Seen within 2026: `products/solar-wind/*` gone (404), the DSCOVR feed stopped,
   the view line removed (May 2026), and Kp JSON reshaped. Mitigations: a server-side adapter layer,
   schema checks, and a "data unavailable" state. No silent fallback to stale data.
2. **No published rate limits or terms for services.swpc.noaa.gov.** `data-access` and the
   disclaimer page did not state any; the disclaimer URL returned 404. Responses carry
   `max-age=60`. Cache server-side and poll no faster than 1/min per product. As US federal
   data it is presumably public domain (**UNVERIFIED**).
3. **OVATION fallback mode is invisible.** When L1 data are bad, SWPC uses a Kp-driven estimate with
   "no forecast lead time"; the JSON does not flag it.
4. **L1 spacecraft transition.** SOLAR-1 is new, ACE is aging, and IMAP is not yet 24/7. The GFZ
   forecast cites ACE as an input.
5. **Kp truth ambiguity** (NOAA vs GFZ) affects both thresholds and verification.
6. **Model bias.** OP-2013 under-predicts occurrence (×1.1–6). Boundary models degrade above
   Kp 6–7, which is exactly the regime that matters for southern Ontario.
7. **Camera-era expectations.** After the 2024 storms, users expect "visible" to mean photographable.
   Mixing the two outcomes corrupts calibration and trust.
8. **Aurorasaurus dependency.** The endpoint is undocumented and terms are unknown; it could vanish
   or be disallowed.
9. **CSWFC** is HTML-only; scraping is brittle and its licence is unconfirmed.
10. **Southern hemisphere / Europe.** The method generalises only if AACGM is used (4.1) and
    hemisphere-specific OVATION output is read. Not tested.

---

## 8. Could not verify (consolidated)

- SWPC's own (pre-May-2026) view-line derivation; usage terms and rate limits for services.swpc.noaa.gov.
- Issue cadence of `noaa-planetary-k-index-forecast.json` and `3-day-forecast.txt` (one issue seen each).
- Machol et al. (2012) headline accuracy numbers (only a secondary conference deck); Mooney 2024 numbers.
- Starkov (1994), Zhang & Paxton (2008) and Carbary (2005) coefficients; the Starkov and Zhang &
  Paxton citations are from memory. Shepherd (2014) and Matzka et al. (2021) citations are from
  memory.
- A naked-eye detection threshold in kR.
- GFZ forecast update cadence, licence and verification; README member count (12–20) vs files (10).
- CSWFC machine-readable feed and licence; AUTUMNX (site timed out); webcam/all-sky endpoints;
  CARISMA near-real-time API.
- Aurorasaurus API terms and the licence of the live data.
- A maintained JS AACGM implementation; the CME arrival-time error figure.
- The SWPC–GFZ Kp disagreement count for 2016 (secondary source).
