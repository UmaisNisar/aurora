# The server stores raw provider responses; the phone builds the bundle (Workers Free can't)

**When this matters:** moving bundle building back to the server, choosing a host, or adding
server-side work such as the Phase 5 alert loop.

- **Measured 2026-11-30, before any Phase 2 code:**
  - `buildRecorded` took about 2.4 s in Node and produced 1.6 MB of JSON (239 kB gzipped).
  - Cloudflare Workers Free allows 10 ms of CPU per invocation.
  - After the `hourlyToSlots` fix the build takes about 120 ms (about 155 ms in a browser Web
    Worker). That is still about 12 times too much.
- **So the cron only fetches and stores** verbatim snapshots, one section per invocation:
  - `space` every 10 min;
  - `sky` hourly at :05;
  - `ens` hourly at :25, downloaded only when Open-Meteo shows a new ECMWF run;
  - `clim1`/`clim2`/`clim3`, one ERA5 year each, at 03:35, 04:35 and 05:35 UTC. The contract is `packages/bundle/src/snapshot.ts`.
  The same pure `buildLive` runs on the phone, in a Web Worker.
- **Even storing verbatim was over the limit at first.** Deployed, space+sky took 18–41 ms and
  space+clim 50 ms. Fixed with three changes: bodies stored as framed bytes
  (`packages/bundle/src/snapshot-codec.ts`), one native body read, and one section per invocation.
  Finally, the ensemble and each ERA5 year got their own sections. Measured over several runs each: space
  4.0–7.6 ms, sky 4.0–7.1 (but 11.7 in 2 of 8 runs), ens 4.6–6.3, one clim year 4.5–6.9. Details:
  `environment/cloudflare-workers-cpu.md`.
- **Consequence:** the Phase 5 alert loop needs server compute from somewhere other than Workers Free.
- **Free-tier budgets the design is built around:**
  - KV allows 1,000 writes a day. The cron uses typically ≤ 237 and at most 417 (count in
    `apps/worker/src/scheduled.ts`). Measured: 14 in an hour that also ran three extra clim years,
    so about 200 a day in normal running.
  - KV allows 100,000 reads a day. Snapshots are held in memory for 60 s per isolate, so a request
    flood can't use up the reads the cron needs. `/v1/status` uses no `list()`.
  - Open-Meteo allows 10,000 weighted calls a day. Measured `x-ratelimit-cost` for 31 sites:
    forecast 31, ECMWF ensemble 158.1, ERA5 31 per year. Planned use is about 1,500 a day.

**How we found out:**
- Timings: `performance.now()` and a `--cpu-prof` profile in Phase 2.
- Windows' `process.cpuUsage` ticks in about 15.6 ms steps, so don't use it for timing.
- Open-Meteo costs: from the captured response headers.
