# Run the engine on the real bundles: unit tests on synthetic bundles missed the honesty bugs

**When this matters:** after any change to `packages/core` (engine, policy, explanations) or to the
bundle pipeline.

`npm run probe` (`scripts/probe.ts`) evaluates every bundle from Toronto with a 6 h drive and prints
the app state, headline, top sites, ranges, windows and risks.

In Phase 1 the engine had 42, then 67, passing unit tests on hand-built bundles. Running it on the
real bundles still exposed problems none of those tests could see:
- a closed-at-night site ranked #1;
- duplicated risk lines;
- ERA5 hindsight cloud listed as a "cloud model" reason;
- "1 of 1 activity forecast runs" for observed data;
- a stale 30-hour-old alert turning a quiet night into "Monitoring";
- a bare "Drive-adjusted chance 50%" next to the ranged headline.

`scripts/scenarios.test.ts` now pins those behaviours as invariants on the real bundles. The e2e
honesty tests check them on screen.

Also re-run `npm run bundles` and the probe after pipeline changes. Watch parsing silently dropped
every storm watch while all the tests passed (see
[swpc-watch-validity-is-per-day](../codebase/swpc-watch-validity-is-per-day.md)).

**How we found out:** Phase 1 integration, 2026-11-30. Each of the bugs above was first seen in probe
output or on screen, then pinned by a scenario or e2e test that fails without its fix.
