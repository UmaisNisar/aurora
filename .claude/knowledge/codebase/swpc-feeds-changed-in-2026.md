# NOAA SWPC feeds changed shape in 2026, and some have gaps the docs don't mention

**When this matters:** writing or fixing anything that reads `services.swpc.noaa.gov` (Kp, solar
wind, alerts), or a replay that needs SWPC history.

docs/DATA_SOURCES.md lists the endpoints. These are the traps behind them:

- **The old solar-wind products are gone.** `products/solar-wind/*.json` returns 404. Use
  `json/rtsw/rtsw_mag_1m.json` and `rtsw_wind_1m.json`.
  - These mix three spacecraft. On 2026-11-30 the mag feed had 1,439 rows from `SOLAR1`
    (`active: true`) plus inactive `ACE` and `IMAP` rows.
  - Always filter `active: true`, or you average across spacecraft.
- **The Kp forecast JSON** (`products/noaa-planetary-k-index-forecast.json`):
  - It is now a list of objects (`{time_tag, kp, observed, noaa_scale}`), no longer arrays with a
    header row.
  - At capture it had **no rows for the current UTC day**. The missing blocks come from the same
    issue of `text/3-day-forecast.txt`, which also states the issue time. That is why the recorded
    bundle has a second provenance, `swpc-3day-text` ("supplied 7 of 12 blocks").
- **`Last-Modified` changes every minute** on SWPC responses, so it is not an issue time. Use the
  issue time printed in the product text.
- **The FTP archive is the only source of past alerts and watches.**
  - `ftp://ftp.swpc.noaa.gov/pub/alerts/alerts_YYYYMM.html`. The host refuses HTTPS, so capture uses
    curl over FTP via `execFile` (no shell).
  - It keeps watches, warnings and daily forecast text. It does **not** keep the 3-day Kp grid
    (`pub/forecasts/three_day` only goes back to Sept 2026).
  - So a replay has no archived Kp forecast. Its activity must be GFZ definitive Kp, labelled
    `observed`.
- **No published rate limits or terms.** Responses carry `max-age=60`, so poll a product at most once
  a minute.

**How we found out:**
- Phase 0 and 1, 2026-11-29/30.
- The 404 and the rtsw source counts were checked with curl.
- The Kp/3-day merge and the FTP behaviour were seen in `scripts/capture.ts` and
  `scripts/build-bundle.ts` runs, and are pinned by `scripts/build-bundle.test.ts` ("SWPC JSON +
  3-day merge").
