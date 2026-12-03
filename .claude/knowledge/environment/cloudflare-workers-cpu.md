# Workers Free CPU: what actually costs CPU, measured on Cloudflare

**When this matters:** changing anything in `apps/worker` that touches response bodies, adding a section or
provider, or a cron run's CPU creeping towards 10 ms.

**Phase 4 (2026-12-03):** Open-Meteo sections are now point shards of ≤ 31 sites (`sky2`, `ens2`, `clim1b`, …), so
each run still moves the bytes measured below; the crons moved (clim to :07/:17/:27, ens2 at :35). Non-space runs
now open only their own section's KV head; space ticks open every active section's head (11 at 62 sites, 16 at 93,
was 6). **Not yet measured on Cloudflare:** CPU of a space tick with 11 heads, of the shard-2 runs, and of an
isolate start that imports the larger live catalog.

**Measured 2026-12-03 after the Phase 4 deploy:** single-section runs ~6 ms, idle slots 0 ms, but a space tick that
also bootstrapped one section 11–19 ms (space+sky2 11, space+ens2 11, space+sky 18, space+ens 19). Since then
bootstraps run only in idle cloud slots (`bootstrapTick` in `apps/worker/src/scheduled.ts`) and space ticks open only
space's head; only a 93-site catalog (no idle slot) still bootstraps on the space tick.

- **Limit:** Workers Free allows 10 ms of CPU per invocation, for HTTP and cron alike. Cloudflare's docs say an
  isolate gets "some built-in flexibility" for infrequent overruns but is terminated if it overruns
  consistently. Runs of 35–80 ms all finished `ok` here, so an overrun does **not** show up as a failure at
  first. Watch the numbers, not the outcome.
- **How to measure:**
  - `npx wrangler tail aurora --format json`: each event has `cpuTime` and `wallTime`. The tail can stall
    silently, so check that it's still writing.
  - GraphQL `workersInvocationsAdaptive`, grouped by `datetimeMinute`, with `quantiles { cpuTimeP50 }` (µs).
    With one cron per minute that is the run's own CPU, and it covers gaps in the tail. The token comes from
    wrangler's config; refresh it first with `npx wrangler whoami`.
  - `performance.now()` inside a Worker doesn't advance during CPU work, so it can't measure CPU.
- **Measured 2026-11-30 (ms of CPU per cron invocation):**

  | Change | space (50 KB) | sky | clim (ERA5) |
  |---|---|---|---|
  | Original: TextDecoder + one JSON value, chunk-by-chunk body reads, sections combined | 4–11 (median 6) | +12–35 with space | 50 with space |
  | Framed bytes, but still a chunk-by-chunk `reader.read()` loop | 4–6 | 14 with space | 47 with space |
  | …and `Accept-Encoding: identity` | — | — | 80 with space |
  | One native `arrayBuffer()` read, compressed responses | 4–6 | — | 14 with space (20 with identity) |
  | One section per invocation, ensemble inside sky (0.66 MB), 3 years in one value (2.3 MB) | 4–6 | 7, 10, 14 | 9 (one run) |
  | **Final:** ensemble in its own `ens` section, one ERA5 year per section (`clim1`–`3`, 0.74 MB each) | **4.0–7.6** (16 runs) | **4.0–7.1; 11.7 twice** (8 runs, 0.16 MB) | **4.5–6.9** (5 runs) |

  Also final: `ens` downloading a new run (0.5 MB, staged by moving the stored run time back) 5.3, and a genuinely new ECMWF run (18Z, fetched 03:25 UTC 12-01) 6.3; `ens` with no new
  run (meta only, no KV read or write) 4.6–5.2. Bootstrap runs (space plus one absent section, first deploy
  only) 8.7–16.3.
- **What we learned:**
  - The JavaScript chunk loop over the response stream was the big cost (about 20–35 ms per MB), not
    TextDecoder or JSON.stringify. Read bodies with one native call (`new Response(body).arrayBuffer()`).
  - Uncompressed responses cost *more* CPU, not less, so keep the default `Accept-Encoding`.
  - Every section that shares an invocation adds up, so each section gets its own cron minute.
  - There is a floor of about 4–6 ms per run whatever its size (runtime, fetches, KV heads). Once a run is near
    it, cutting bytes barely helps: going from three ERA5 years to one cut clim from 9 to about 6.
  - Single runs vary by about 2×: a 0.16 MB sky run measured 11–13.8 ms in about a third of its :05 runs and
    4–9 otherwise. A temporary per-request diagnostic (2026-12-01, since removed) logged body bytes, fetch time
    and content-encoding for each request. The 11 ms run at 16:05 and the 5 ms run at 15:05 were the same:
    848/955/608/151,6xx bytes, fetches of 83–180 ms, and encoding `none` for every request (the runtime appears
    to decompress before the Worker sees the response, so that field tells us nothing). So response size,
    latency and compression are ruled out. Every run over 10 ms still ended `ok`: Free has not cut one off yet.
  - Never judge from one sample. Collect several by temporarily adding cron minutes (each Open-Meteo run costs
    31 of 10,000 daily calls), then restore the real schedule.
- **Still unmeasured:** what makes some sky runs cost 11–14 ms (not the payload; possibly isolate start-up),
  and an `ens` run whose download fails (it keeps the previous value, so it re-reads 0.5 MB).
  A sky + ens overlap can't happen: they run at :05 and :25.

**How we found out:** Phase 2 deployment testing, 2026-11-30 to 2026-12-01. Every change above was deployed.
Runs were forced by deleting a section's KV key (and its `attempt:` key) or by temporary cron minutes, and CPU was
read from `wrangler tail` and the GraphQL analytics.
