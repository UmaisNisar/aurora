# Aurora

A map-first web app for people in southern Ontario who want to see the northern lights. It answers three questions: is the drive worth it tonight, where should I go, and when should I leave?

**Live:** https://aurora.aurora-hunt.workers.dev

![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-20232A?logo=react)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)
![MapLibre](https://img.shields.io/badge/MapLibre-GL-396CB2)
![Vitest](https://img.shields.io/badge/tests-Vitest%20%2B%20Playwright-6E9F18)

Most aurora apps show a Kp number and leave the rest to you. Aurora combines the geomagnetic forecast with cloud, darkness, moonlight and driving time for each place, and says plainly when the data is too old or incomplete to give an answer.

## What it does

- Compares 62 forecast sites and gives each night a state: *Can't tell yet*, *Not worth the trip*, *Conditions developing*, *Possible* or *Promising*.
- Shows the chance of a sighting as a range, labelled Experimental, with a separate confidence level.
- Plans the trip: when to leave, when you arrive, the viewing window and a timeline for the night.
- Suggests places to stop from a set of 5,148 candidates built from OpenStreetMap and park data.
- Expedition mode follows a trip in progress, estimates your position when there is no GPS, suggests a reroute if conditions change, and records what you saw.
- Sends optional push alerts about aurora activity, with quiet hours and a nightly cap.
- Works offline once installed, and can replay three past storms (May 2024, September 2024, November 2025) through the same engine.

## How it is built

An npm-workspaces monorepo in TypeScript. The forecasting engine is a pure package with no I/O, used unchanged by the live app, the replays, the tests and the nightly verification job.

```mermaid
flowchart LR
  subgraph Sources
    A[NOAA SWPC]
    B[GFZ Kp / Hp30]
    C[Open-Meteo]
  end
  A & B & C --> W[Cloudflare Worker<br/>cron, one section per run]
  W --> KV[(KV: raw responses)]
  KV -->|/v1 snapshot| P[Phone: Web Worker<br/>builds the bundle]
  P --> E[Pure engine<br/>packages/core]
  E --> UI[React + MapLibre]
  W -->|Web Push| UI
  G[GitHub Actions] --> L[(forecast-log branch)]
  L --> V[Nightly scoring<br/>packages/verification]
```

### Decisions worth reading

**The server does almost no work, so it fits in 10 ms of CPU.** The Workers free plan allows 10 ms of CPU per run, and storing the weather data as JSON was measured at 18-50 ms. The Worker now stores each provider's response untouched in a small framed format: a magic line, a one-line header of byte lengths, then the raw bodies. The phone does the parsing and building in a Web Worker. See [snapshot-codec.ts](packages/bundle/src/snapshot-codec.ts), the cron schedule in [scheduled.ts](apps/worker/src/scheduled.ts), and [live.worker.ts](apps/web/src/live/live.worker.ts).

**Probabilities come from pairing scenarios, not multiplying them.** Multiplying hourly chances treats each hour as independent, which overstates the odds on a long night. Instead, every geomagnetic scenario is paired with every cloud-ensemble member, and the engine counts the weighted share of pairs with at least one visible slot. Time slots are bits in a `Uint32Array`, so a pair is tested with a bitwise AND. See [pairing.ts](packages/core/src/probability/pairing.ts). Every tunable number is in one file, [m0.ts](packages/core/src/method/m0.ts).

**The forecast checks itself.** A scheduled workflow logs forecasts to an add-only branch, and a nightly job scores them against the observed Kp index and ERA5 cloud using Brier score, log loss and reliability. The job that runs third-party code has no write token, and [a guard](scripts/verify/add-only-guard.mjs) rejects any change to past entries. See [forecast-log.yml](.github/workflows/forecast-log.yml), [verify.yml](.github/workflows/verify.yml) and [packages/verification](packages/verification/src).

**Web Push written on WebCrypto.** The usual `web-push` library needs a Node API that Workers did not provide, so message encryption (RFC 8291) and VAPID signing (RFC 8292) are implemented directly in [webpush.ts](apps/worker/src/webpush.ts).

Missing or stale input never falls back to a default value; the answer becomes "Can't tell". An ESLint rule keeps the engine free of I/O.

### Privacy

There are no accounts. Your starting point is rounded. The optional drive-time request sends only a coarse 0.05 degree cell, and the alert service does not accept a location at all.

## Run it locally

Needs Node 22 or later. Recorded and replay data work without any keys or a running Worker.

```bash
npm install
npm run dev          # http://localhost:5173, builds the recorded data first
```

For live data, run the Worker alongside it and trigger a fetch:

```bash
npm run dev:worker   # http://127.0.0.1:8787
curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*"
```

Optional Worker variables, listed in `apps/worker/.dev.vars.example`: `ORS_API_KEY` (road drive times), `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (push), `ADMIN_TOKEN`, `REGISTRATION_CODE`. Deployment steps are in [apps/worker/README.md](apps/worker/README.md).

## Tests

```bash
npm test             # unit, scenario and failure-injection tests
npm run e2e          # Playwright at an iPhone viewport
npm run typecheck
npm run lint
npm run probe        # print the engine's result for every recorded bundle
```

## Project layout

| Path | Contents |
|---|---|
| `apps/web` | The installable web app |
| `apps/worker` | Cloudflare Worker: scheduled fetches, API, push |
| `packages/core` | The forecasting engine |
| `packages/providers` | Parsers for each data source |
| `packages/bundle` | Snapshot format and bundle builder |
| `packages/verification` | Forecast scoring |
| `pipelines` | Python pipelines for stops and geomagnetic coordinates |
| `data` | Recorded inputs with checksums, and the site list ([details](data/README.md)) |

The method is written up in [FORECASTING_METHODOLOGY.md](docs/FORECASTING_METHODOLOGY.md) and the system in [TECHNICAL_ARCHITECTURE.md](docs/TECHNICAL_ARCHITECTURE.md). These documents were written before and during the build, so some status lines are older than the code.

## Data sources

| Source | Used for | Terms |
|---|---|---|
| NOAA SWPC | Kp forecast, alerts, OVATION aurora map | US government data |
| GFZ Potsdam | Kp and Hp30 indices, Kp ensemble | CC BY 4.0 for the indices |
| Open-Meteo | Cloud forecasts, ensembles, ERA5 history | CC BY 4.0, free tier is non-commercial |
| OpenStreetMap via Geofabrik | Candidate stops | ODbL; the derived stop database is ODbL too |
| CPCAD and Parks Canada | Protected areas | Open Government Licence - Canada |
| Ontario provincial parks | Park boundaries | Open Government Licence - Ontario |
| OpenFreeMap, OpenMapTiles | Base map | © OpenStreetMap contributors |
| openrouteservice (optional) | Road drive times | Needs a key |

Full details are in [DATA_SOURCES.md](docs/DATA_SOURCES.md).

## Status and limitations

- Deployed and running on live data. The method is experimental and has not been calibrated against enough real nights, so treat the percentages as rough guidance. The two highest states, *Strong* and *Exceptional*, are switched off for that reason.
- Covers southern Ontario only.
- Without an openrouteservice key, drive times are straight-line estimates and are labelled that way.
- Light pollution is not measured yet; the pipeline has a step for it, but the data has not been added.
- Always check road, weather and access conditions yourself before driving at night.
