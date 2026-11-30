# Phase 1 — Product foundation (approved 2026-11-29)

## Goal
An installable, map-first PWA on an iPhone viewport. It has a map, a bottom sheet with 3 fixed
detents, preferences, ranked destinations, a full trip briefing, and a basic expedition mode. It
runs the **real `m0` engine** (docs/FORECASTING_METHODOLOGY.md, rev 2) on two kinds of data:
- **recorded real data:** dated NOAA, GFZ and Open-Meteo responses;
- **a replay library:** 10 May 2024, plus nights with poor, conflicting or short conditions. Each
  replay states exactly which inputs are observed, which are archived forecasts, and which are
  reconstructed.

No invented forecast values. No accounts, keys or spending.

## Owner decisions applied
- Experimental ranges, shown with uncertainty and explanations. They never justify a long drive on
  their own (methodology §10.2 long-drive rule). Strong and Exceptional are disabled.
- $0 is absolute. Cloudflare is a candidate to test in Phase 2, not a dependency. Nothing in Phase 1
  needs a server.
- Precise location stays on-device. Phase 1 makes no network calls with location; drive times are
  straight-line estimates computed on-device.
- Access, parking and overnight rules are per-site facts with sources. No blanket park claims.

## Ownership (no two agents write the same folder)
| Owner | Folders |
|---|---|
| Coordinator (main session) | root config, `packages/core/src/types/`, `packages/core/src/index.ts`, docs, plan, integration (`apps/web/src/App.tsx` after wave 1), final validation |
| Engine agent (backend-developer) | `packages/core/src/**` except `types/` and `index.ts` (it proposes exports to the coordinator) |
| Data agent (backend-developer) | `packages/providers/`, `scripts/`, `data/` |
| UI shell agent (frontend-developer), wave 1 | `apps/web/**` |
| UI integration agent (frontend-developer), wave 2 | `apps/web/src/{data,sheet,expedition,sw}`, `apps/web/public` |
| Test agent (test-engineer), wave 3 | `apps/web/e2e/`, plus scenario tests in `packages/core/src/scenarios/` |

## Steps
| # | Change | Size | Who |
|---|---|---|---|
| 1 | Scaffold, toolchain (TS 6.0.3, because typescript-eslint doesn't support 7 yet), shared contract `core/types` | done | coordinator |
| 2 | `packages/core` engine: m0 config, geo (haversine, straight-line drive), astro, kpReq-v0 + penalties, regimes, weights, pairing, sensitivity range, confidence, window/leave-by, policy-v0 (long-drive rule, disabled states), ranking, app state, explanations, freshness, reachability table. Tests for every rule. | ~1,500 | engine agent |
| 3 | Data: capture script (SWPC, GFZ, Open-Meteo for ~30 seed sites; no keys) → dated raw fixtures + `recorded` bundle; seed sites from OSM with per-site access research; AACGM mlat via Python `aacgmv2`; replay bundles (10 May 2024 + contrasting nights) with exact origin labels; `data/bundles/index.json` | ~800 + data | data agent |
| 4 | UI shell: tokens, custom dark MapLibre style (OpenFreeMap), map, markers, home + straight-line ring, sheet with 3 detents, preferences sheet, status pill, presentational components for verdict, list, numbers and timeline typed on `SiteEvaluation`. No fake data. | ~1,300 | UI shell agent |
| 5 | Integration: load bundles + engine, mode/replay picker with disclosure, briefing (why, risks, sources, freshness), app states | ~900 | UI integration agent |
| 6 | Expedition mode (recorded/replay only: countdown, window outlook, conditions, prep and safety, at-site red-light mode, outcome report stored on-device only) + PWA (manifest, SW, install card) | ~800 | UI integration agent |
| 7 | Scenario validation (engine on real recorded and replay bundles: poor conditions, conflicting models, short windows, long drives) + e2e on an iPhone viewport (detents, marker → briefing, banners, stale, no layout shift, expedition) | ~500 | test agent |
| 8 | Review after each step; final `/code-review`; fix; final validation and report | — | code-reviewer + coordinator |

Waves:
- **Wave 1 (parallel):** steps 2, 3, 4.
- **Wave 2:** steps 5 and 6.
- **Wave 3:** step 7, then step 8.

## How we will know it works
- `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` pass. Playwright passes. New
  tests are checked once to fail when the code is broken on purpose.
- The reachability table is published in the report.
- The replay of 10 May 2024 reaches an opportunity state, and other nights honestly don't.
- By hand on an iPhone over the LAN:
  - add it to the Home Screen;
  - drag the sheet;
  - tap a marker to open the briefing;
  - open Sources and check that the disclosure is clear;
  - start an expedition in the replay;
  - confirm the banner is always visible.

## Open questions
None blocking.
