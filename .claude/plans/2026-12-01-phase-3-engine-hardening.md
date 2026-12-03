# Phase 3: Forecasting engine hardening (method m1)

## Goal
Replace the heuristic `kpReq-v0` with a boundary model built from published, cross-checked coefficients
(`kpReq-v1`) and decide on evidence whether Strong and Exceptional can be enabled.

Also:
- per-site magnetic local time;
- a monotone ECMWF ensemble rule;
- a model-disagreement detector feeding "What could go wrong";
- the systematic forecast log running every day.

The method doc moves to `m1`. Everything stays $0, uncalibrated and labelled Experimental.

## Findings (state after Phase 2, uncommitted on `phase-2/data-integration`)
- **Already done, not redone here:**
  - **Climatological scenario sets** (§5.3, §6) are built from live data. They cover 60 nights of GFZ
    definitive Kp, ±30 days (`packages/bundle/src/config.ts:7`), and 30 nights of ERA5 cloud. The no-climatology cap
    (`packages/core/src/engine/evaluate.ts:232`) now fires only when a section is missing.
  - **Monotonicity property tests** ("more cloud never raises p" and others) exist in
    `packages/core/src/engine/engine.test.ts:142`.
  - **"What could go wrong"** exists in `packages/core/src/explain/index.ts:85`.
  - **Disputed deterministic cloud slots** are detected in `packages/core/src/probability/scenarios.ts:202`.
- **ECMWF ensemble:** 51 members are fetched live for all 31 sites at 158 cost units a run. A shortlist is
  only needed once sites grow, so it moves to Phase 4. The scaling heuristic is knowingly
  non-monotone (methodology §15.10, `scenarios.ts:163`) and was due to be fixed "when real ensembles arrive".
- **`kpReq`:**
  - `v0` sits behind a model interface (`KpRequiredModel` in `packages/core/src/visibility/kpReq.ts`), so `v1` can
    sit beside it.
  - MLT is approximated by local mean solar time (`approxMlt`).
  - Strong and Exceptional are disabled by owner decision until `v1` lands (methodology §10.2, roadmap).
- **Coefficient sources:**
  - Sigernes et al. 2011, J. Space Weather Space Clim. (open access), compares Starkov (1994) and Zhang &
    Paxton (2008) as functions of Kp. It says the nightside equatorward boundary is well defined for Kp ≤ 7.
  - Starkov's Kp→AL cubic and the boundary expansion coefficients are in its tables, and a KHO/UNIS document
    reproduces them.
  - The original Starkov 1994 (Geomagnetism and Aeronomy) is not openly available.
- **The systematic log can't run on the Worker.** Running the engine takes about 120 ms of CPU against Workers
  Free's 10 ms. It needs another free runner (see Open questions).
- **Still open from Phase 2:** sky cron runs hit 11.7 ms CPU in 2 of 4 regular :05 runs, cause unknown.

## Steps
| # | Change | Files | Size | Who |
|---|---|---|---|---|
| 0 | Branch `phase-3/engine-hardening` (after the Phase 2 decision below) | git | — | main session |
| 1 | **Coefficient research.** Extract the Kp→AL cubic and the nightside equatorward-boundary coefficients from Sigernes et al. 2011, cross-check against a second independent source, reproduce one published figure value, and record Case et al. 2016's view-line rule. Write `docs/research/kpreq-v1-sources.md` with table and page references. **Stop rule:** if two sources don't agree or the reproduction fails, `v1` does not land and Strong/Exceptional stay off. | docs/research | ~150 lines of doc | general-purpose (web) |
| 2 | **`kpReq-v1`.** Starkov boundary(MLT, Kp) in AACGM latitude, plus viewing geometry computed from the horizon elevation and emission height (replacing the 4–6° prior). Inverted per slot. The MLT dependence moves into the boundary, so `mltPenalty` is not applied on top (no double counting); `skyPenalty` is kept. Unit tests against the research values. | packages/core/src/visibility, method | ~300 | backend-developer |
| 3 | **Per-site MLT.** `add_mlat.py` also stores the AACGM MLT offset; `approxMlt` is replaced, keeping the v0 fallback for sites without it. | pipelines/aacgm, data/sites, core | ~80 | main session |
| 4 | **Comparison and decision.** A script prints `v0` vs `v1` `kpReq` for all 31 sites at Kp 3–9 and runs `npm run probe` on the 3 replays. Checks: May 2024 G5 must still reach southern Ontario, the quiet nights stay quiet. Also compared with Case et al. 2016. Decision recorded in `docs/research/kpreq-v1-comparison.md`. | scripts, docs | ~200 | main session |
| 5 | **Monotone ensemble rule** replacing the §6 scaling. New property test: more deterministic cloud never raises p when the ensemble is present. | probability/scenarios.ts, tests | ~80 | main session |
| 6 | **Model-disagreement detector.** Ensemble vs deterministic disagreement and GFZ vs SWPC disagreement feed the confidence factors and plain-language "What could go wrong" items. | probability, uncertainty, explain, tests | ~200 | backend-developer |
| 7 | **Strong/Exceptional**, only if step 4 supports it and you agree: enable them behind `kpReq-v1`, still Experimental, and still never justifying a long drive on their own. | method/m0→m1, ranking, web states | ~60 | main session |
| 8 | **Systematic forecast log** (§12.1): every site × the 21–00 and 00–03 local windows × leads {1,3,6,12,24,48 h}, evaluated site-only (no user origin, so no user location anywhere). Each run fetches the deployed `/v1/snapshot/*`, runs `buildLive` and the engine, and appends compact §11.1 records. The host depends on the decision below. The shown/alerted log is deferred to Phase 5 (no alerts yet; it would also carry user-derived data). | scripts/log, CI workflow, docs | ~350 | backend-developer |
| 9 | **Method doc `m1`:** §4.4 becomes the spec, plus §6, §12.1 and §15, the changelog, `methodVersion` `m1`, the roadmap and the knowledge entries. | docs, core/method | ~150 | main session |

Total about 1.5k lines, in line with the roadmap's estimate. Each delegated step gets a `code-reviewer` pass, and the end
gets a full `/code-review`.

## How we will know it works
- **Gate (roadmap):**
  - method doc at `m1`;
  - property tests green, including the new ensemble one;
  - the log written by real scheduled runs for at least a day, records checked by hand.
- **Checks:** `npm test`, typecheck, lint, build, all e2e, plus `npm run probe` on the recorded bundle and the
  3 replays, with expected outcomes written down *before* the change.
- **In the app:** live bundle on the deployed URL; the states and explanations read sensibly for tonight. You
  test on the iPhone.
- `v1` vs `v0` differences explained site by site in the comparison doc.

## Decisions (owner, 2026-12-01)
1. Phase 2 committed first: `e409365` on `phase-2/data-integration`; Phase 3 on `phase-3/engine-hardening`.
2. The log runs on GitHub Actions in a new private repo, as compact JSONL on a `forecast-log` branch. Not D1.
3. Strong/Exceptional: enable behind `kpReq-v1` only if the step 4 comparison supports it; you see the
   comparison first.
4. A log-only sky CPU diagnostic is deployed to the existing Worker, in parallel.
5. **`kpReq-v1` rejected** after step 4: Starkov saturates above Kp ~7 (southern sites "never", even at Kp 9) and
   the diffuse variant is far too optimistic. Owner chose: keep `v0` plus per-site MLT. Strong/Exceptional stay
   off. Step 2 is dropped and step 7 is not done. Record: `docs/research/kpreq-v1-comparison.md`.

## Open questions (as asked; answered above)
1. Commit Phase 2 before starting, so Phase 3 is a separate, reviewable diff?
2. Where the systematic log runs and lives. It needs a GitHub remote either way: a private repo, ~12 runs a day
   × ~1.5 min ≈ 540 of the 2,000 free Actions minutes a month.
   - a log branch of compact JSONL, about 20 MB a year gzipped;
   - or Cloudflare D1, a new free resource needing a scoped API token as a GitHub secret.
3. Strong/Exceptional after `v1`: enable if the comparison supports it, or keep off until calibrated?
4. Deploy a log-only diagnostic for the sky 11.7 ms runs first? It records the response encoding and bytes per
   fetch.
