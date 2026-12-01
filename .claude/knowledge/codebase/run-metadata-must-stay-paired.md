# Keep each forecast with the files that date it, or old data passes as fresh

**When this matters:** changing the worker's keep-previous logic (`apps/worker/src/scheduled.ts`
`RUN_GROUPS` / `assembleEntries`), or how `packages/bundle/src/build.ts` sets `issuedAt`.

Several products take their issue time from a **different file** than the data:
- GEM and GFS from the `om-meta-*` run metadata;
- the ECMWF ensemble from `om-meta-ecmwf_ifs025_ensemble`;
- the SWPC Kp JSON from the `swpc-3day` text.

When the data fetch fails, the worker keeps the old data with its old `retrievedAt`. If the small
companion file succeeds in that same run, the old data gets **today's** issue time. A 20-hour-old
cloud forecast was then judged 3 hours old and produced a number where the answer should have been
"Can't tell".

There are two guards, and both must stay:
1. **Worker:** data and its companions are kept or replaced together. If the data is fresh but a
   companion failed, no companion is stored, so the issue time is unknown and the data ages from its
   `retrievedAt`.
2. **Builder:** a companion whose stated issue/init time is later than the data's `retrievedAt`, or
   that came from a different fetch run, is ignored (issue time "not stated").

**How we found out:**
- Phase 2 independent review, 2026-11-30, reproduced the bug with real `data/live` snapshots
  (Open-Meteo).
- The failure-injection tests (`scripts/failure-injection.test.ts`) found the same bug for SWPC.
