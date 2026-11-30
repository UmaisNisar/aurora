# data/

Everything the Phase 1 app shows comes from the files here. Nothing in this folder is invented.

| Folder | In git? | What it is |
|---|---|---|
| `raw/` | Yes | Real provider responses, captured once on 2026-11-30 (UTC) by `scripts/capture.ts`. Each capture folder has a `manifest.json` listing, per file: source URL, request body, HTTP status, retrieval time, SHA-256, size and the response headers we kept (`content-type`, `last-modified`, `x-ratelimit-*`). No cookies, keys or credentials were sent or stored. |
| `sites/` | Yes | `site-picks.json` is the hand-checked access research, one official source per site. `seed-sites.json` is built from it plus `raw/osm-sites` by `scripts/build-sites.ts`, and `pipelines/aacgm/add_mlat.py` adds magnetic latitude. |
| `bundles/` | **No** (generated) | The Bundle files the app loads. `npm run bundles` rebuilds them from `raw/` + `sites/`. They run automatically before `npm run dev`, `npm run build`, `npm test` and `npm run e2e`. A rebuild is byte-identical to the original apart from `issuedAt` (the build time), verified 2026-11-30. |

## What each raw capture is for

| Capture | Used to build | Contents and provenance |
|---|---|---|
| `raw/recorded-20261130T0300Z/` | `recorded-20261130T0300Z` (the "Recorded" source) | Live responses captured 03:00–03:01 UTC, replayed unchanged:<br>• **NOAA SWPC**: Kp forecast JSON, 3-day forecast text, alerts.<br>• **GFZ Potsdam**: Kp ensemble (4 members at capture); Hp30 recent observations.<br>• **Open-Meteo**: GEM + GFS deterministic cloud; ECMWF 51-member ensemble; model-run metadata; ERA5 history for the 2023–2025 sky climatology.<br>• `points.json`: the 31 site coordinates the weather was requested for. |
| `raw/replay-2024-05-10/` | the 10–11 May 2024 replay (G5, mostly clear) | Retrieved in 2026 from archives:<br>• GFZ definitive Kp/Hp30 (**observed**, what happened).<br>• SWPC monthly alert archive (**genuine archived** watches/warnings).<br>• Open-Meteo: one archived ECMWF run (**archived forecast**); GEM/GFS stitched from previous runs (**reconstructed**); ERA5 (**observed**, comparison only); ERA5 climatology 2021–2023. |
| `raw/replay-2025-11-11/` | the 11–12 Nov 2025 replay (strong storm, overcast) | Same kinds as above; climatology 2022–2024. |
| `raw/replay-2024-09-11/` | the 11–12 Sep 2024 replay (late activity, models disagree) | Same kinds as above; climatology 2021–2023. |
| `raw/gfz-kp-definitive/` | the activity climatology of all four bundles | GFZ definitive Kp, 1990 to capture time (CC BY 4.0). Sixty past nights from the same season are sampled from it per bundle, never including the replay night itself. |
| `raw/osm-sites/` | `sites/seed-sites.json` | The Overpass response the seed sites were selected from (ODbL 1.0). It contains no OSM user metadata. |

Which labels mean what (`recorded`, `observed`, `archived-forecast`, `reconstructed`) is defined in
`packages/core/src/types/index.ts` (`DataOrigin`). Each bundle's `disclosure` lines state them in
plain words.

## Kept locally but not committed
Four files in `raw/recorded-20261130T0300Z/` are listed in its manifest, but no build or test reads
them. They are git-ignored:
- `gfz-hp30-ensemble.json`: no contract field for it until the nowcast work in Phase 3;
- `gfz-kp-recent.json`;
- `swpc-kp-observed.json`;
- `om-meta-cmc_gem_gdps.json`: Open-Meteo's metadata for this model was stale at capture.

A fresh clone therefore has manifest entries without files for these four. `RawStore.load` only
reads files that a build asks for, so nothing breaks.

## Licences and attribution
- NOAA SWPC: US Government (presumed public domain).
- GFZ Kp/Hp30: CC BY 4.0. The GFZ forecast files carry only an "as-is" disclaimer.
- Open-Meteo: CC BY 4.0, free non-commercial tier.
- OpenStreetMap: ODbL 1.0. Site data derived from it is ODbL.
- Each bundle carries its own attribution lines; see also docs/DATA_SOURCES.md.

## Re-capturing
`npx tsx scripts/capture.ts` fetches fresh data. It needs no keys and stays inside the free limits
(it reads `X-RateLimit-*` and backs off). A new recorded capture gets a new folder; replays are
re-captured by id. Rebuild sites with `npx tsx scripts/build-sites.ts`, then
`pipelines/aacgm/add_mlat.py` (build-sites clears the magnetic latitudes).
