# @aurora/worker

Cloudflare Worker (Free plan). It serves the PWA from `apps/web/dist` and the `/v1` API. It never builds
bundles: two crons store provider responses verbatim in KV, one section per invocation, and the phone builds the
bundle. Contract: `packages/bundle/src/snapshot.ts`. A third cron runs the activity-only alert tick (below).

The forecast sites come from the live catalog `data/sites/forecast-sites.json`. Every Open-Meteo section is split
into point shards of at most 31 sites (catalog order), one shard per section; the schedule has slots for 3 shards
(93 sites), and the ids follow from the catalog size (`sectionIdsFor`).

| Section | Cron (UTC) | Contents |
|---|---|---|
| `snap:space` | every 10 min | SWPC and GFZ space weather |
| `snap:sky`, `sky2`, `sky3` | :05, :15, :45 hourly | Open-Meteo cloud forecast (GEM/HRRR/GFS) and its 3 model-run metas, one shard each |
| `snap:ens`, `ens2`, `ens3` | :25, :35, :55 hourly | ECMWF ensemble and its meta, one shard each. Downloaded only when that shard's meta shows a new run; otherwise no read and no write |
| `snap:clim1`, `clim1b`, `clim1c` … `clim3c` | year 1/2/3 at 03/04/05, in the last idle cloud slots (62 sites: shard 1 at :45, 2 at :55; 31: :55; 93: in place of space at :10/:20/:30) | one ERA5 cloud year and shard each |

A cloud slot whose shard the catalog does not use is an **idle slot** (at 62 sites :45 and :55; at 31 also :15 and
:35): it bootstraps one section with no usable stored value (first deploy, lost value, a shard added to the catalog),
clim shards first, and does nothing else (except at 03–05 UTC, when the daily clim runs use these slots). A space tick plus a bootstrap measured 11–19 ms of CPU on Cloudflare
(2026-12-03), one section ~6 ms, so no invocation does two sections' work. Sky and ens are fetched in full at their own
slot anyway, so only clim shards wait for an idle slot: all 11 sections at 62 sites are filled within 3 h of a deploy.
At 93 sites there is no idle slot and the space tick bootstraps instead, over 10 ms of CPU: the price of 93 sites.
So is a shard stored for other
points than the catalog's: each Open-Meteo value's KV metadata keeps a hash of its shard's points (`p`), and a
mismatch counts as absent (ens then ignores "same run", and the old entries are never kept). Values stored before
the hash existed have none, so the first deploy with it refetches every Open-Meteo section once (sky and ens at
their slots, clim in idle slots): at 62 sites about 564 weighted calls and 10 snapshot writes, once. Open-Meteo: at most one section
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

Drive-time limits are best effort. The daily ORS counter (`ors:count:<day>`, stop at 50) is a KV
read-then-write, so concurrent requests can overshoot it. The per-IP limit (20 cache misses an hour) lives in
one isolate's memory, so it resets when the isolate does and is not shared between isolates. **Keep the endpoint
keyless (no `ORS_API_KEY`) until the deploy has measured KV write headroom** (cron at 62 sites: typically 268–330 writes a
day, worst case ≤ 498; at 93 sites 330–423, worst ≤ 747; counted in `src/scheduled.ts`; each drive-time cache miss
adds two, ≤ 100 at the stop of 50). The KV budget below shows the sum.

## Alerts, devices and reports (Phase 5)

Alerts are **activity only** (policy `alerts-a1`, FORECASTING_METHODOLOGY §10.3.1): the full engine cannot run in
10 ms of CPU. Nothing here accepts or stores a location.

| Endpoint | Auth | What |
|---|---|---|
| `POST /v1/devices` | none | `201 {deviceId, deviceSecret}`; the secret is shown once, KV keeps its SHA-256. Global caps: 6 devices, 3 new a day (503 beyond); devices whose pushes never worked or failed for 48 h are evicted to make room. With `REGISTRATION_CODE` set it needs `Authorization: Bearer <code>` (401 otherwise) |
| `PUT /v1/devices/:id/alerts` | `Bearer <deviceSecret>` | `{subscription:{endpoint,keys:{p256dh,auth}}, kpThreshold 0–9, quietHours:{start,end,timeZone}\|null, nightlyCap 1–3}` → 204. Apple/Google/Mozilla/Microsoft push hosts only; p256dh must be a point on P-256; unchanged settings cost no write; 3 changes a day |
| `GET /v1/devices/:id` | device | `{lastCheckedAt, lastSentAt, healthy}` (healthy: subscribed, last push OK, a tick in the last 45 min) |
| `POST /v1/devices/:id/test` | device | 202 after the push service accepted it; 3 a day; 410 if the subscription is gone |
| `DELETE /v1/devices/:id` | device | 204; erases the device, subscription and settings |
| `GET /v1/push/public-key` | none | `{key, registrationCode}` (`registrationCode`: whether registering needs the code); 503 without `VAPID_PUBLIC_KEY` |
| `GET /v1/ovation` | none | SWPC `ovation_aurora_latest.json` streamed through unread, `max-age=60`; 502 on upstream failure |
| `POST /v1/devices/:id/outcomes` | device | opt-in report `{siteId, night, eye, camera, sky, methodVersion, stateShown, pShown, expedition}` → 204; nights ≤ 2 days back; one key per device and night, 3 writes each (an identical repeat writes nothing); no `list()` |
| `GET /v1/admin/outcomes?night=` | `Bearer <ADMIN_TOKEN>` | that night's reports; everyone is refused while `ADMIN_TOKEN` is unset |

KV keys: `device:<id>` (45-day TTL, renewed by use), `devices:index`, `alerts:tick` (the last tick's value and time),
`outcome:<night>:<deviceId>` (that device's reports for the night, by site).

**Alert tick** (`2-59/10`, `src/alerts.ts`):
- It reads `alerts:tick` and `snap:space`, and decodes only the SWPC Kp forecast and 3-day text.
- It computes tonight's value: forecast max over the dark hours left (21:00–05:00 Toronto), and SWPC's latest observed
  or estimated Kp during them (an estimate is always called "SWPC estimate", never observed).
- While that value is usable, it reads the index and each device.
- It fires at `kpThreshold + 0.33`, upgrades only above tonight's highest alert, and sends one "eased off" notice after
  two ticks below `kpThreshold − 0.33`. It respects quiet hours and the nightly cap (eased-off included).
- Stale data never fires.
- At most 4 pushes a run; the rest spill to the next tick. Failed attempts count; failing devices go last and back off
  exponentially from their first failure (tried again 2, 4, 8 … ticks later), with no KV write per failure.
- One device's error never stops the others or the tick record.
- Devices whose pushes have failed for over 48 h, or that never had a push accepted 48 h after registering, are evicted
  (so the phone should send a test alert when alerts are turned on).

CPU, measured in Node with `npx tsx apps/worker/scripts/bench-alerts.ts`: decoding the space snapshot ≈ 0.1 ms, one
push ≈ 0.3–0.4 ms, a tick with 4 pushes ≈ 2 ms. Confirm on Cloudflare with `wrangler tail` (`cpuTime`) on the first
nights with alerts.

**KV writes a day** (counted in `src/devices.ts`, `KV_BUDGET`):

| Source | Worst case |
|---|---|
| tick key (a write per tick only while tonight is evaluated, noon–05:00; else a 30-min heartbeat) | ≤ 117 |
| registrations | ≤ 6 |
| index rewrites (deletions, evictions) | ≤ 9 |
| devices: 13 each (3 changes, 3 tests, 3 alerts, 2 failure records, gone, TTL refresh) × 6 | ≤ 78 |
| outcome reports: 3 a night × 3 nights × 6 devices | ≤ 54 |
| **total** | **≤ 264** |

With the cron's worst case at 62 sites (498) and the ORS stop (≤ 100) that is ≤ 862 of 1,000; `devices.test.ts` computes
it from the constants and fails if it passes 1,000. At 93 sites the cron's worst case is 747 and the sum would not fit.
Lists: only the admin read lists.

Residual risk: registration is open unless `REGISTRATION_CODE` is set, and a real browser subscription passes every
check, so someone with 6 working subscriptions can hold every slot until they are deleted. Set the code to close it.

## Local dev

    npm run build -w @aurora/web   # the Worker serves ../web/dist
    npm run dev:worker             # wrangler dev --test-scheduled, local KV, no Cloudflare login

Trigger the cron with `curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*"`.
`/__scheduled` does not reach the Worker: only `/v1/*` runs the Worker first, so the SPA fallback answers it.

## Secrets

Copy `.dev.vars.example` to `.dev.vars` locally (git-ignored); in production use `npx wrangler secret put <NAME>`.
- `ORS_API_KEY`: without it, routing reports `unavailable`.
- `VAPID_PRIVATE_KEY`: generate the pair with `node apps/worker/scripts/gen-vapid.mjs <file>`.
  - It writes the private JWK to `<file>` (new, owner-only) and prints only the public key.
  - Run `npx wrangler secret put VAPID_PRIVATE_KEY < <file>`, then delete the file.
  - Put the printed key in `wrangler.jsonc` `vars` as `VAPID_PUBLIC_KEY`.
  - Without both, push is off: `/v1/push/public-key` is 503 and the tick logs `push not configured`.
- `ADMIN_TOKEN`: a long random string for `/v1/admin/outcomes`.
- `REGISTRATION_CODE` (optional): when set, `POST /v1/devices` needs it as a Bearer token, compared in constant time.

Vars (not secret, in `wrangler.jsonc`): `APP_URL` (opened by a notification tap), `VAPID_SUBJECT`, and
`VAPID_PUBLIC_KEY` once generated.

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
