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

1. A gate fetches `due.mjs` alone and exits when nothing is due: 6 of the 14 hours are only due in the other DST
   period. All year, 8 hours a day have something due, 12 pairs a day, so an on-time schedule logs each pair once.
   About 420 runs a month: ~240 full runs (2–3 billed min) and ~180 early exits (1 billed min), roughly 660–900 of
   the 2,000 free minutes of a private repo.
2. Otherwise the workflow runs `npm ci`, `npm run bundles`, then the logger.
3. The logger writes one new file per run, `YYYY/MM/DD/HHMMSSZ.jsonl` (UTC time of the run), on the orphan branch `forecast-log`.
   The commit step refuses anything but new files: no edit, delete or rename of an earlier run's file. The write token
   reaches only the fetch and push steps; checkout keeps no credentials, so `npm ci` scripts never see it.

Each run fetches the deployed Worker's `/v1/snapshot/<section>` and builds the live bundle with `buildLive`, as
the phone does. It then runs `evaluateSite` for each site with:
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

## Record (schema 1), one JSON object per line

| Field | Meaning |
|---|---|
| `schema`, `loggedAt` | 1; when the line was written |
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
| `slots` | per 30-min slot in the window: `time, kpReq, kpMedian, kpMin, kpMax, ceffByModel, visibility` |
| `fetchFailures` | `[{ section, reason }]` for snapshots that could not be fetched or read; `[]` normally |

When the bundle cannot be built, the line is `{ schema, loggedAt, error }` instead.

The log never holds coordinates, a user origin, drive details or explanation text. A pair logged twice (a
manual run, a retried run) has the same `siteId`, `windowStart` and `leadTargetH`; deduplicate on those.
