# @aurora/worker

Cloudflare Worker (Free plan). It serves the PWA from `apps/web/dist` and the `/v1` API. It never builds
bundles: three crons store provider responses verbatim in KV, one section per invocation, and the phone builds the
bundle. Contract: `packages/bundle/src/snapshot.ts`.

| Section | Cron (UTC) | Contents |
|---|---|---|
| `snap:space` | every 10 min | SWPC and GFZ space weather |
| `snap:sky` | :05 hourly | Open-Meteo cloud forecast (GEM/HRRR/GFS) and its 3 model-run metas |
| `snap:ens` | :25 hourly | ECMWF ensemble and its meta. Downloaded only when the meta shows a new run; otherwise no read and no write |
| `snap:clim1`–`3` | 03:35, 04:35, 05:35 daily | one ERA5 cloud year each |

A section with no stored value (first deploy, lost value) is started from the space cron, one per run.

Snapshots are stored and served in a framed format (`packages/bundle/src/snapshot-codec.ts`): a magic line, a
one-line JSON header naming each entry's byte length, then the provider bodies verbatim. The cron only copies
bytes; decoding and JSON-escaping multi-MB bodies cost 18–50 ms of CPU per run on Cloudflare, against the Free
plan's 10 ms. The phone decodes it and still reads the older plain-JSON format. Served as `text/plain` so
Cloudflare compresses it.

- `GET /v1/snapshot/:section`: stored snapshot (ETag, 304). Held in memory 60 s per isolate, so a request flood
  can't use up KV's 100,000 daily reads, which the cron needs.
- `GET /v1/status`: per-section freshness from KV metadata, from the same 60 s cache (no `list()`).
- `POST /v1/drive-times` with `{"cell":"<lat>,<lon>"}` (JSON, ≤ 200 bytes): openrouteservice matrix for a 0.05°
  cell, cached 30 days; 503 without a key. POST so the cell never appears in a logged URL; GET is 405.

Drive-time limits are best effort. The daily ORS counter (`ors:count:<day>`, stop at 300) is a KV
read-then-write, so concurrent requests can overshoot it. The per-IP limit (20 cache misses an hour) lives in
one isolate's memory, so it resets when the isolate does and is not shared between isolates. **Keep the endpoint
keyless (no `ORS_API_KEY`) until the deploy has measured KV write headroom** (cron: typically ≤ 237 writes a day,
worst case ≤ 417, counted in `src/scheduled.ts`; each drive-time cache miss adds two).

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
