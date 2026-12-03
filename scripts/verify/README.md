# Verification report

Scores the systematic forecast log (`scripts/log/README.md`) against truth, by component (methodology §12.2), and
reports the pre-registered "Calibrated" switch (§12.3) without applying it. The scoring itself is the pure package
`packages/verification`. This folder holds the I/O: truth fetchers, the truth cache and the runner.

## What it does

`run.ts --log <forecast-log checkout> --out <dir> [--now <iso>]`:

1. Reads every `*.jsonl` run file of the log in path order (not `truth/`, `reports/` or dot folders). Error lines
   (`{ schema, loggedAt, error }`) and unparseable lines are counted, never scored.
2. Works out the truth it needs: the UTC days of every slot of each record that is not Can't tell, and only days
   that are over by `--now`.
3. Loads the truth cache from `<log>/truth/` and `<out>/truth/`, and fetches only what is missing:
   - **Activity:** GFZ Kp from `kp.gfz.de/app/json` (the API `capture.ts` uses for definitive Kp), one request for
     every needed day that has no definitive file. A day is kept only with all eight 3-h blocks. Status `def` on
     all eight blocks is definitive; anything else (`pre`, `now`) is provisional, scored in the provisional stream
     and never used for the switch.
   - **Sky:** ERA5 hourly `cloud_cover_low`, `cloud_cover_mid`, `cloud_cover_high` from the Open-Meteo historical
     archive (`models=era5`), at each site's coordinates. A site-day with any null hour is "no truth yet" (ERA5 runs
     about 6 days behind): it is left out, never filled, and asked for again next run.
4. Matches records with truth (`matchRecords`) and builds the report (`buildReport`, `renderReportHtml`).
5. Writes `reports/YYYY-MM-DD/verification.json` and `index.html` (the UTC date of `--now`). If a report for that
   date already exists, none is written: files are never replaced.

The same log, truth and `--now` give byte-identical reports (seeded bootstrap, sorted inputs).

### Truth rules

- **Clear sky** is the engine's own rule: effective cloud `effectiveCloudPct(low, mid, high)` = max(low, mid,
  0.5·high) from `@aurora/core`, clear at ≤ `M0.clearCeffMax` (30 %), the same `≤` as `isClear`. A 30-min slot uses
  the hour it starts in. **ERA5 has no visibility, so the visibility part of "clear" (≥ 1000 m) is not verified.**
  The report says so.
- **Darkness:** schema-2 records carry the engine's per-slot `dark` flag, and matching reads it. Schema-1 records
  have no flag: darkness is inferred from `kpReq` (set only in dark slots), and a schema-1 record flagged
  `not-reachable-by-model` is left out of the sky stream (`darknessUnknown`).
- **Coordinates** come from `data/sites/forecast-sites.json`, then `data/sites/seed-sites.json`. Site ids are stable
  forever (`.claude/knowledge/codebase/site-ids-and-order-are-contracts.md`). A site in neither gets no sky truth;
  the report lists it.
- Open-Meteo's latest ERA5 months are ERA5T (preliminary), which ECMWF may revise slightly; they are treated as
  final.

### Truth cache (add-only, on the `forecast-log` branch)

| File | Written when |
|---|---|
| `truth/kp/YYYY-MM-DD.provisional.json` | the UTC day has all 8 blocks and some are not definitive; once only |
| `truth/kp/YYYY-MM-DD.definitive.json` | all 8 blocks are definitive. It supersedes the provisional file, which stays |
| `truth/sky/YYYY-MM-DD.<run stamp>.json` | the sites of that day with all 24 hours of all three layers; a site still missing later gets a new file |

A day is the UTC day: both standard windows of a night fall in one UTC day (01:00–08:00 UTC across DST).

## Cost

- **Open-Meteo:** one POST per chunk of ≤ 14 days and ≤ 100 sites, billed one weighted call per location. Each run
  asks for the days not yet in the cache. Normally that is the ~6 days ERA5 has not reached yet, in one request:
  **62 weighted calls per run** for the 62 forecast sites. The cap is 2 chunks a run: at most **124 weighted calls**.
  That is far below the 10,000 a day of the free tier. (Checked live: 31 locations, 1 day, 3 variables billed 31.)
- **GFZ:** at most one request per run.
- **GitHub Actions:** one run a day. Install takes about 1 min. Report building grows linearly with the log
  (measured locally: 12 s for a month of log, about 105 s for three months). That is about 2 billed minutes a run
  now (**~60 min a month**), rising to about 4–5 min a run after a season (~150 min a month). With the logger's
  660–900 min, the total stays under the 2,000 free minutes. A run is capped at 20 min.

## Workflow and the race with the logger

`.github/workflows/verify.yml` runs at 10:23 UTC daily (and on demand). It follows `forecast-log.yml`: the checkout
keeps no credentials, the token reaches only the fetch and push steps through an http extraheader with `add-mask`,
and `add-only-guard.mjs` refuses a commit with anything but new files.

Both workflows push to `forecast-log`. They share the concurrency group `forecast-log`, so only one of them runs at a
time, and 10:23 UTC falls in the 05–11 UTC gap the logger never uses. `verify.test.ts` checks both. One GitHub caveat:
a group holds one running and one pending run, and a third arrival cancels the pending one. That needs three runs
within minutes of each other, which this schedule does not produce. A push that still fails leaves nothing on the
branch: the next night's run fetches and writes it again.

## Run it locally

```sh
git fetch origin forecast-log
git worktree add --detach <tmp>/forecast-log FETCH_HEAD
npx tsx scripts/verify/run.ts --log <tmp>/forecast-log --out <tmp>/out    # writes only under --out
git worktree remove <tmp>/forecast-log
```

It prints the headline: line counts, immature counts, and n and nights per component and lead bin.
