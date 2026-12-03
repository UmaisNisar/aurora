# Aurora — Development Roadmap

> Status: Phase 0 complete (docs), 2026-11-29. Each phase ends at a gate: builds, tests pass, and
> it has been seen working on an iPhone-sized viewport (and later a real iPhone). Nothing is
> committed or deployed without the owner's go-ahead.

## Summary

| Phase | Outcome | Depends on | Rough size |
|---|---|---|---|
| 0 Research & architecture | These docs + research notes | — | done |
| 1 Product foundation | Installable PWA: map, sheet, preferences, briefing, running the real `m0` engine on **recorded real data** | Decisions D1–D3 | ~3–4k lines |
| 2 Data integration | Live providers, Worker, bundle, freshness, CPU spike | Cloudflare account; ORS key | ~2–3k lines |
| 3 Forecasting engine hardening | `kpReq` from a published boundary model, climatological scenario sets, ENS shortlist, explanations, forecast logging live | Phase 2 | ~1.5–2k lines |
| 4 Destination discovery | Offline pipeline → candidate tiles + ≤300 forecast sites for Ontario; drive-time area | Geofabrik/CPCAD/ON parks; Falchi request | ~1.5k lines (Python + TS) |
| 5 Trip experience | Expedition mode, route, alerts + Web Push, reroute, outcome reports | Phases 2–4; VAPID | ~2–3k lines |
| 6 Verification & calibration | Component verification jobs, reliability dashboards, calibration switch | Logged data (activity/sky: weeks; end-to-end: years) | ~1–1.5k lines |

## Decisions needed before Phase 1

| # | Decision | Recommendation |
|---|---|---|
| D1 | Show a % before calibration? (a) range + Experimental, (b) no % (state + components + "x of 10 activity runs"), (c) single % labelled uncalibrated | **(a)**. It meets the brief's ask for a visibility estimate while staying honest. (b) is the most conservative. |
| D2 | Is Aurora non-commercial for now? | **Yes, for v1.** It keeps the free Open-Meteo tier and the Falchi atlas usable. Revisit before any public launch. |
| D3 | Hosting: Cloudflare (Workers + D1) vs Vercel + Neon vs GitHub Actions batch | **Cloudflare**, gated by the Phase 2 CPU spike |
| D4 | Launch region | **Ontario** (plus the immediately adjacent areas reachable within 6 h of the Golden Horseshoe). The architecture is global; the curated data is regional. |

## Owner actions (things only you can do)

| When | Action |
|---|---|
| Before Phase 2 | Create a Cloudflare account (free). Sign up for an openrouteservice API key (free). |
| Before Phase 4 | Request the Falchi 2016 atlas download (GFZ form, non-commercial). |
| Any time (optional, high value) | Email Aurorasaurus asking to use their historical reports for calibration. Email GFZ about reuse terms for the forecast files. I can draft both. |
| Before using the OSRM fallback | Email the FOSSGIS routing operators (draft provided on request). |

## Phase 1 — Product foundation

**Goal:** a beautiful, installable map-first PWA that already tells the truth. It runs the real
`m0` engine on **recorded real data**: NOAA, GFZ and Open-Meteo responses captured during
development, stored as dated fixtures, and shown in the UI with a permanent "Recorded data from
<date> — not live" banner. Nothing invented.

- npm-workspaces monorepo, strict TS, ESLint import boundaries, Vitest, Playwright.
- `packages/core`: types, `m0` config, astro, `kpReq-v0`, pairing, sensitivity range (with climatological members
  as "unavailable", which lowers confidence instead of inventing a base rate), window, states,
  confidence, explanations. Fully unit-tested.
- `apps/web`:
  - design tokens and custom dark map style;
  - MapLibre map; the bottom sheet with three fixed detents; preferences (start point, max drive,
    thresholds);
  - markers; briefing with the timeline strip; app states (Quiet, Developing, Opportunity,
    Stale, Can't tell);
  - PWA manifest + service worker; safe areas.
- **Destinations for Phase 1:** a seed list of ~25–40 real Ontario sites extracted from OSM with
  their source links and honest access labels. These are not yet the Phase 4 pipeline output.
- **Drive times for Phase 1:** a straight-line estimate, clearly labelled "straight-line estimate".

**Gate:** builds; all tests pass; Playwright e2e on an iPhone viewport (detents, marker → briefing,
stale banner, no layout shift); you try it on your phone via the local network.

## Phase 2 — Data integration

> **Status 2026-12-01:** deployed for testing at https://aurora.aurora-hunt.workers.dev (Workers
> Free; uncommitted on `phase-2/data-integration`). The Worker stores raw snapshots in six sections,
> one per invocation, and the phone builds the bundle (TECHNICAL_ARCHITECTURE §1 revision). D1 and R2
> are not used.
> - Measured CPU per cron run, over several runs each:
>   - space 4.0–7.6 ms;
>   - sky 4.0–7.1 ms, but 11.7 in two of its four regular :05 runs;
>   - ens 4.6–6.3 ms, including a genuinely new ECMWF run;
>   - one clim year 4.5–6.9 ms.
> - **Open:**
>   - sky's occasional 11.7 ms runs: cause unknown;
>   - an ens run whose download fails is unmeasured;
>   - ORS is deferred (no key);
>   - iPhone testing by the owner.

- **Opens with a spike:** a Worker on Cloudflare Free running a real space-weather tick and weather
  tick. Measure CPU ms, payload sizes and bundle size. Choose the hosting path per
  TECHNICAL_ARCHITECTURE §2.
- Provider adapters with zod schemas and recorded fixtures: SWPC (Kp forecast, Kp 1m, rtsw,
  alerts), GFZ (Kp and Hp30 ensembles), Open-Meteo (forecast with POST batching and the rate
  shaper).
- Bundle builder; `/v1/bundle`, `/v1/status`; KV and D1 migrations; ingest-run provenance; R2
  archive (if R2 is free without a card).
- ORS proxy: matrix and route, per-cell cache, budget guard. Straight-line fallback.
- Freshness end-to-end: soft/hard limits, stale UI, offline behaviour.

**Gate:** live data on the phone with correct ages; deliberately broken providers produce Can't
tell, never a number; CPU and write budgets measured and recorded in the knowledge base.

## Phase 3 — Forecasting engine hardening

> **Status 2026-12-02:** done; method `m1`, deployed (Worker version 1ed93a48), committed on `phase-3/engine-hardening`.
> - `kpReq-v1` (Starkov) tried and **rejected**: it saturates above about Kp 7. `v0` is kept, with per-site
>   AACGM MLT. Strong and Exceptional stay disabled (`docs/research/kpreq-v1-comparison.md`).
> - Climatological scenario sets were already live from Phase 2.
> - Ensemble rule made monotone. Ensemble-vs-deterministic and activity disagreement feed confidence and "What
>   could go wrong".
> - The systematic forecast log (`scripts/log/`) runs on GitHub Actions in the private repo `UmaisNisar/aurora`
>   and writes to its `forecast-log` branch. It replaces "logging verified in D1": there is no D1.
> - The ENS shortlist moves to Phase 4; it is only needed with many more sites.

- Source and verify boundary-model coefficients (Starkov 1994 / Carbary 2005), build `kpReq-v1`
  with the viewing geometry, compare it against `v0` and Case et al. 2016, and record the decision.
  **"Strong" and "Exceptional" states stay disabled until this lands.**
- Climatological scenario sets: historical activity trajectories from GFZ definitive Kp (CC BY 4.0) and
  clear-sky climatology per site from Open-Meteo historical data.
- ECMWF ENS shortlist path; the model-disagreement detector; "What could go wrong" text.
- **Forecast logging live:** shown, alerted and systematic evaluations into `evaluations`.

**Gate:** method doc updated to `m1`; property tests (monotonicity: more cloud never raises the
chance; later arrival never adds pre-arrival minutes); logging verified in D1.

## Phase 4 — Destination discovery

> **Status 2026-12-03:** built and deployed; committed on `phase-4/destination-discovery`.
> - `pipelines/destinations/` builds 62 forecast sites (31 hand-checked seeds + 31 pipeline picks, ≥ 35 km apart,
>   ≥ 25 km from cities and 10 km from towns) and 5,148 candidate stops in 2° tiles (ODbL).
> - **≤ 300 forecast sites is not possible at $0**: Open-Meteo bills per location (~47 calls per site per day).
>   Open-Meteo sections are point shards of 31; 62 sites ≈ 2,900 calls a day (hard stop 4,500).
> - Light pollution: the NASA Black Marble step is built but needs the owner's free Earthdata account; until
>   then darkness is "not yet measured" (`bortleEst` null).
> - Not built: the drive-time area (needs an ORS key) and the "dark, no known public place to stop" gap layer
>   (needs darkness data).
> - Gate: the label check of 30 random candidates against live OSM tags passed and no cluster has a closed or
>   permit marker; the satellite look is the owner's (`docs/research/phase-4-spot-check.md`).

- Python pipeline: Geofabrik Ontario → candidates. Hard safety excludes; CPCAD and Ontario parks
  per-site night-access status (verified per park or "unknown — check"), never inferred from park type alone; access labels; light pollution (Falchi); water-to-north score; merging; clustering
  into ≤ 300 forecast sites; 2° tiles; ODbL notice. Monthly rebuild.
- AACGM 1° lookup grid.
- Matrix-derived approximate drive-time area (144 ring samples), labelled "approximate".
- "Dark, no known public place to stop" gap layer.

**Gate:** a manual spot-check of 30 random candidates against satellite imagery and park pages;
zero private or closed-at-night sites ranked first in the spot-check.

## Phase 5 — Trip experience

> **Status 2026-12-03:** built and deployed; committed on `phase-5/trip-experience`.
> - Alerts are an **activity-only server trigger** (owner decision; the full-engine alert loop cannot run on
>   Workers Free): the phone registers a Kp threshold, quiet hours and a nightly cap, never a location; the
>   Worker's alert tick (4th cron) sends Web Push (RFC 8291/8292, WebCrypto) "Open Aurora to check clouds".
>   Policy `alerts-a1`, methodology §10.3.1. Caps: 6 devices, 3 new a day (KV Free). Optional `REGISTRATION_CODE`
>   secret restricts who can register.
> - Expedition: 10-min live re-evaluation, deterioration notice, reroute card (§10.4, with the alternative's access
>   label), leave-by countdown, temperature/wind chill/clothing (aged like the cloud forecast), where to look +
>   compass, NOAA OVATION nowcast via `/v1/ovation`, destination-only route hand-off (no ORS).
> - Outcome reports per §12.1, stored on the phone; uploaded only with "Share my reports" (off by default).
> - Gate still open for the owner: install on the iPhone Home Screen, turn alerts on, receive the test alert.

- Expedition mode: route (ORS geometry), leave-by countdown, window outlook, temperature and wind
  chill, clothing and safety guidance, red-light mode, Wake Lock (iOS 18.4+), where-to-look
  compass, OVATION nowcast once near the site.
- Alerts: device registration, prefs sync, alert-tick, VAPID/WebCrypto push, declarative payloads,
  hysteresis, quiet hours, daily cap, "alerts healthy" status.
- Re-evaluation every 10 min during a trip; deterioration notices; reroute rules.
- Outcome reports (eye / camera / none / clouded out).

**Gate:** a real iPhone install receives a test alert; the expedition flow is walked end-to-end; a
privacy review shows no raw coordinates server-side.

## Phase 6 — Verification and calibration infrastructure

> **Status 2026-12-03:** built; committed on `phase-6/verification`.
> - `packages/verification`: Brier, BSS (vs the sample's own base rate), log loss, reliability bins and logistic
>   slope/intercept, ROC AUC, a block bootstrap by night, and the pre-registered "Calibrated" switch (§12.3),
>   computed and reported, never applied automatically. Persistence as a reference and a per-region split are not
>   built yet (one region today).
> - `scripts/verify` + `.github/workflows/verify.yml` (nightly 10:23 UTC): GFZ Kp truth (definitive vs provisional
>   kept apart), ERA5 effective-cloud truth (visibility not verifiable), truth cached as new files, reports in
>   `reports/<date>/` on the `forecast-log` branch.
> - Both workflows split into a read-only build job and a publish job that never runs npm code.
> - Gate: the first report exists only once truth covers logged windows (ERA5 lags ~5 days); see the handoff.

- `packages/verification`: Brier, BSS, log loss, reliability bins, ROC AUC, bootstrap CIs.
- Nightly jobs: activity exceedance vs GFZ definitive Hp30, and sky clear fraction vs
  historical/analysis cloud. Both need **no users**, so they are possible weeks after Phase 3
  logging starts.
- A reliability-diagram page (internal) per component, lead bin and region.
- The pre-registered "Calibrated" switch (methodology §12.3), per component first.

**Gate:** the first component reliability report from real logged forecasts, with whatever sample
size exists stated plainly.

## What can be done now vs later

| Capability | Now ($0) | Needs data/time | Needs money |
|---|---|---|---|
| Live activity + cloud + darkness scenarios, arrival-aware windows, states | ✅ | | |
| Experimental sighting chance with range | ✅ | | |
| Calibrated activity component | | Weeks to months of logs + GFZ truth | |
| Calibrated sky component | | Weeks to months of logs + analysis cloud | |
| Calibrated end-to-end naked-eye probability | | **Years** of outcome reports (or Aurorasaurus data, if permitted) | |
| Exact 1–6 h isochrones | | | Self-hosted routing server |
| Commercial use | | | Open-Meteo paid plan or ECCC; light-pollution model swap |
| Alert loop CPU headroom | Probably (spike decides) | | Workers Paid ~$5/month if the spike fails |
| Tree-aware horizons | | Canopy data / user reports | |
