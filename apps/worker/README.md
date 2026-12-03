# @aurora/worker

Cloudflare Worker (Free plan). It serves the PWA from `apps/web/dist` and the `/v1` API. It never builds
bundles: three crons store provider responses verbatim in KV, one section per invocation, and the phone builds the
bundle. Contract: `packages/bundle/src/snapshot.ts`.

The forecast sites come from the live catalog `data/sites/forecast-sites.json`. Every Open-Meteo section is split
into point shards of at most 31 sites (catalog order), one shard per section; the schedule has slots for 3 shards
(93 sites), and the ids follow from the catalog size (`sectionIdsFor`).

| Section | Cron (UTC) | Contents |
|---|---|---|
| `snap:space` | every 10 min | SWPC and GFZ space weather |
| `snap:sky`, `sky2`, `sky3` | :05, :15, :45 hourly | Open-Meteo cloud forecast (GEM/HRRR/GFS) and its 3 model-run metas, one shard each |
| `snap:ens`, `ens2`, `ens3` | :25, :35, :55 hourly | ECMWF ensemble and its meta, one shard each. Downloaded only when that shard's meta shows a new run; otherwise no read and no write |
| `snap:clim1`, `clim1b`, `clim1c` … `clim3c` | year 1/2/3 at 03/04/05, shard 1/2/3 at :07/:17/:27 | one ERA5 cloud year and shard each |

A slot whose shard the catalog does not use does nothing. A section with no stored value (first deploy, lost
value, a shard added to the catalog) is started from the space cron, one per run. So is a shard stored for other
points than the catalog's: each Open-Meteo value's KV metadata keeps a hash of its shard's points (`p`), and a
mismatch counts as absent (ens then ignores "same run", and the old entries are never kept). Values stored before
the hash existed have none, so the first deploy with it refetches every Open-Meteo section once, one per space
tick: at 62 sites about 564 weighted calls and 10 snapshot writes, once. Open-Meteo: at most one section
a minute (≤ ~158 weighted calls; the limit is 600, and a run over 500 is refused); ≈ 2,940 calls a day at 62
sites and ≈ 4,410 at 93, against a hard stop of 4,500 (`src/scheduled.ts`).

Snapshots are stored and served in a framed format (`packages/bundle/src/snapshot-codec.ts`): a magic line, a
one-line JSON header naming each entry's byte length, then the provider bodies verbatim. The cron only copies
bytes; decoding and JSON-escaping multi-MB bodies cost 18–50 ms of CPU per run on Cloudflare, against the Free
plan's 10 ms. The phone decodes it and still reads the older plain-JSON format. Served as `text/plain` so
Cloudflare compresses it.

- `GET /v1/snapshot/:section`: stored snapshot (ETag, 304). Held in memory 60 s per isolate, so a request flood
  can't use up KV's 100,000 daily reads, which the cron needs.
- `GET /v1/status`: per-section freshness from KV metadata only (value streams are cancelled unread, no `list()`),
  reused for 60 s per isolate.
- `POST /v1/drive-times` with `{"cell":"<lat>,<lon>"}` (JSON, ≤ 200 bytes): openrouteservice matrix for a 0.05°
  cell, cached 30 days; 503 without a key. POST so the cell never appears in a logged URL; GET is 405.

Drive-time limits are best effort. The daily ORS counter (`ors:count:<day>`, stop at 150) is a KV
read-then-write, so concurrent requests can overshoot it. The per-IP limit (20 cache misses an hour) lives in
one isolate's memory, so it resets when the isolate does and is not shared between isolates. **Keep the endpoint
keyless (no `ORS_API_KEY`) until the deploy has measured KV write headroom** (cron at 62 sites: typically 268–330 writes a
day, worst case ≤ 594; at 93 sites 330–423, worst ≤ 747; counted in `src/scheduled.ts`; each drive-time cache miss
adds two, so the ORS stop of 300 misses would not fit beside the worst case).

## Local dev

    npm run build -w @aurora/web   # the Worker serves ../web/dist
    npm run dev:worker             # wrangler dev --test-scheduled, local KV, no Cloudflare login

Trigger the cron with `curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*"`.
`/__scheduled` does not reach the Worker: only `/v1/*` runs the Worker first, so the SPA fallback answers it.

## Secrets

`ORS_API_KEY` only: copy `.dev.vars.example` to `.dev.vars` locally (git-ignored); in production use
`npx wrangler secret put ORS_API_KEY`. Without it, routing reports `unavailable`.

## Deploy

Deployed 2026-11-30 to https://aurora.aurora-hunt.workers.dev (account subdomain `aurora-hunt`, KV namespace
`AURORA_KV`, id in `wrangler.jsonc`). Redeploy with `npm run build -w @aurora/web` then
`npm run deploy -w @aurora/worker` (needs `npx wrangler login` on the machine).

- `/__scheduled` and `/cdn-cgi/handler/scheduled` do nothing in production (SPA page, Cloudflare 1042): only
  Cloudflare's cron runs the scheduled handler.
- CPU per run: `npx wrangler tail aurora --format json` (each event has `cpuTime`). Per-request invocation logs
  are off in `wrangler.jsonc`; only the Worker's own log lines (counts, no client data) are kept.
- A new cron trigger took ~10 minutes to start after the first deploy. A new workers.dev subdomain took ~2 minutes
  to get its TLS certificate (curl fails with SEC_E_ILLEGAL_MESSAGE until then).
