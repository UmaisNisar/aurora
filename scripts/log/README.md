# Systematic forecast log

The primary verification set of methodology §12.1. For every forecast site it records what the engine forecasts
for two standard windows at fixed leads. It is evaluated for the site alone, with no user and no user location.
The records are later scored against GFZ definitive Kp (activity) and ERA5 cloud (sky), as set out in §12.2.

- **Windows** (America/Toronto local time, DST-aware): `W1` 21:00–00:00 and `W2` 00:00–03:00 the next morning.
  On DST nights W2 lasts 2 h (March) or 4 h (November).
- **Leads:** 1, 3, 6, 12, 24 and 48 h before the window start.
- **Due rule:** a pair is due when `|now − (windowStart − lead)| ≤ 30 min`, over the next three nights
  (`due.mjs`). An instant exactly on :30 is due for both neighbouring hours.
- **Limit today:** live bundles cover 36 h, so 48 h records are `cant-tell` with the flag `beyond-data`. They
  are still logged.

## Schedule and storage

`.github/workflows/forecast-log.yml` runs at :47 in the 14 UTC hours before a pair can be due, in EST or EDT
(`47 0-4,12,13,15,16,18,19,21-23 * * *`). Every pair's target is a whole UTC hour, so a run 13 min early still
matches, and so does one that GitHub delays by up to 43 min. `due.test.ts` checks the cron line against every
pair of 2026–2027.

1. The `build` job (read-only token, no token in any env) makes a shallow checkout, runs `due.mjs` and exits when
   nothing is due: 6 of the 14 hours are only due in the other DST period. All year, 8 hours a day have something
   due, 12 pairs a day, so an on-time schedule logs each pair once.
2. Otherwise it runs `npm ci`, `npm run bundles`, then the logger, which writes one new file,
   `YYYY/MM/DD/HHMMSSZ.jsonl` (UTC time of the run), into a fresh directory uploaded as an artifact. The upload also
   runs after a failed logger run, so its error line is published.
3. The `publish` job (contents: write) never runs npm or the repo's code. It checks out only `forecast-log`, fetches
   `scripts/verify/add-only-guard.mjs` at the run's commit through the API, and refuses an artifact with anything but
   run-file paths (no dot files or links) and a commit with anything but new files: no edit, delete or rename of an
   earlier run's file. It commits and pushes with `core.hooksPath=/dev/null` and `core.fsmonitor=false`; the token is
   passed only to that push (http extraheader, masked). So no dependency code shares a workspace or `.git` with it.
4. `forecast-log.yml` and `verify.yml` share the workflow-level concurrency group `forecast-log`: one run of either at a
   time, so their pushes never race (`scripts/verify/verify.test.ts`).

About 420 runs a month: ~240 full runs (build 2–3 billed min plus publish 1 min) and ~180 early exits (1 billed min;
publish is skipped and not billed), roughly 900–1,140 billed minutes a month. With the verification report (90–180,
`scripts/verify/README.md`) the total is about 1,000–1,320, under the 2,000 free minutes of a private repo.

Each run reads `data/bundles/sites.json` (the live catalog, written by `npm run bundles` from
`data/sites/forecast-sites.json`), fetches every `/v1/snapshot/<section>` that catalog uses (its point shards:
`sky`, `sky2`, `ens`, `ens2`, `clim1`, `clim1b`, …) from the deployed Worker, and builds the live bundle with
`buildLive`, as the phone does. A missing or failed shard leaves only its own sites without that input. It then runs `evaluateSite` for each site with:
- `drive` set to 0 min ("at the site");
- the departure set 25 min before the window start (arrival buffer plus dark adaptation), so the engine's
  search starts at the window start;
- `latestLocalHour` set to the window end.

## Run it locally

```sh
npm run bundles
npx tsx scripts/log/forecast-log.ts --out <tmp dir>                                  # the real time: often nothing due
npx tsx scripts/log/forecast-log.ts --out <tmp dir> --due-at 2026-12-01T14:17:00Z    # choose the pairs due then
node scripts/log/due.mjs --now 2026-12-01T02:17:00Z                                  # which pairs are due
```

- `--now` sets the engine's reference time. Use it only for testing, close to the real time. The snapshots
  are always today's: the engine rejects an input only when its issue time (or, when none is stated, its
  retrieval time) is more than 5 min after `--now`. A past `--now` therefore silently uses data fetched later.
- `--due-at` chooses the pairs only. The workflow passes the time its gate ran.
- `--base` defaults to `https://aurora.aurora-hunt.workers.dev`.
- Exit code: 0 when written or nothing was due, 1 when the bundle could not be built (one error line is
  written), 2 for bad arguments.

## Record (schema 2), one JSON object per line

| Field | Meaning |
|---|---|
| `schema`, `loggedAt` | 2; when the line was written |
| `siteSetVersion` | the live catalog's version id (`siteSetVersion` of forecast-sites.json), so records from different site sets are never pooled by mistake; null if the catalog has none |
| `referenceNow`, `bundleIssuedAt` | the engine's now; the live bundle's issue time (its newest input) |
| `methodVersion`, `policyVersion` | e.g. `m1`, `policy-v0` |
| `siteId`, `windowId`, `windowStart`, `windowEnd` | the site and the standard window (UTC) |
| `leadTargetH`, `leadActualMin` | the nominal lead; minutes from `referenceNow` to the window start |
| `state`, `uncappedState`, `regime` | the recommendation state, before caps, and the activity regime |
| `p`, `pLow`, `pHigh`, `pEval`, `evmMinutes` | the engine's numbers (null when `cant-tell`), rounded to 4 decimals |
| `confidence` | `{ level, factors: { lead, activity-agreement, sky-agreement, freshness } }` scores 0–2 |
| `caps`, `flags` | the engine's caps and flags, verbatim |
| `window` | the engine's recommended window inside the standard one, or null |
| `components` | §12.2 verification: `activityReachShare` (forecast weight reaching kpReq in a dark slot of the search) and `skyClearShare` (forecast weight with a clear dark slot); null when Can't tell |
| `provenance` | per input judged for the site: `{ id, origin, retrievedAt, issuedAt, status }` |
| `slots` | per 30-min slot in the window: `time, dark, kpReq, kpMedian, kpMin, kpMax, ceffByModel, visibility`. `dark` (schema 2) is true when the engine treats the slot as dark (its darkness class is not `not-dark`, the condition under which it computes `kpReq`); read it instead of inferring darkness from `kpReq`, which is also null when the record is Can't tell |
| `fetchFailures` | `[{ section, reason }]` for snapshots that could not be fetched or read; `[]` normally |

When the bundle cannot be built, the line is `{ schema, loggedAt, siteSetVersion, error }` instead
(`siteSetVersion` null when the catalog itself could not be read).

Schema history: 1 (Phase 3) had no `siteSetVersion` and no per-slot `dark`; every schema-1 record was made for the
31 seed sites.

The log never holds coordinates, a user origin, drive details or explanation text. A pair logged twice (a
manual run, a retried run) has the same `siteId`, `windowStart` and `leadTargetH`; deduplicate on those.
