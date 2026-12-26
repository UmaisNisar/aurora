# Aurora — Technical Architecture

> Status: Phase 0, 2026-11-29. Evidence: [research/pwa-platform-and-hosting.md](research/pwa-platform-and-hosting.md),
> [research/maps-routing-destinations.md](research/maps-routing-destinations.md). The forecasting
> method is in [FORECASTING_METHODOLOGY.md](FORECASTING_METHODOLOGY.md).

## 1. The decisive design choice

**The forecast for a place does not depend on who asks. The trip does.**

So the system splits in two:

1. **Server: a shared regional forecast.** On a schedule, it builds a **forecast bundle**: for
   every *forecast site* in the region (≤ ~300 clusters of good viewing spots), slot-by-slot
   components (activity scenarios, cloud scenarios, darkness, moon, `kpReq` inputs), with full
   provenance. API usage and CPU scale with the number of **sites**, not users. Open-Meteo counts
   every location as a call, so this split is what makes $0 possible.
2. **Phone: the trip maths.** It runs the same pure TypeScript engine on-device:
   - drive times from the user's (rounded) origin cell,
   - arrival → window → pairing → state → ranking.

   The precise home location never leaves the device. Server CPU stays tiny.

3. **Server alert loop.** It runs the **same engine** for each device that opted into alerts, using
   the preferences and origin cell the device registered.

```
                 ┌──────────────────── Scheduled ingestion (server) ─────────────────────┐
 NOAA SWPC ───┐  │ spaceweather-tick (*/10)   weather-tick (hourly, :17)   daily (03:30)  │
 GFZ Potsdam ─┼─►│  adapters → validate → normalise → ActivityScenarios / SkyScenarios    │
 Open-Meteo ──┘  │                 └──► bundle builder ──► forecast-bundle vN (KV/edge)    │
                 │                 └──► forecast log (D1)    housekeeping, aggregates     │
                 └───────────────────────────────┬────────────────────────────────────────┘
                                                 │ GET /v1/bundle (ETag, issuedAt)
 Static (build-time pipelines)                   ▼
 OSM/Geofabrik, CPCAD, ON parks, ─► sites.json + candidate tiles ─► PWA (MapLibre, engine)
 light pollution, AACGM grid                     ▲          │ rounded origin cell
                                                 │          ▼
                                   GET /v1/drive-times?cell=… ─► ORS matrix (cached per cell)
 Alerts: alert-tick (*/10) ─► engine per subscribed device ─► dedupe/hysteresis ─► Web Push
```

### Revision in Phase 2 (2026-11-30): the server stores raw responses, the phone builds the bundle

Measured before any Phase 2 code (see `.claude/plans/2026-11-30-phase-2-data-integration.md`):
- building the recorded bundle took **~2.4 s** in Node (mostly one fixable hot spot), and the bundle
  was **1.6 MB** of JSON, against an estimate of 150–300 KB gzipped;
- Workers Free allows **10 ms of CPU** per invocation, so even an optimised build won't fit
  reliably.

So the scheduled job **fetches provider responses and stores them verbatim** as six section
snapshots (contract in `packages/bundle/src/snapshot.ts`):
- `space` every 10 min;
- `sky` hourly;
- `ens` hourly, downloaded only when a new ECMWF run appears;
- `clim1`–`clim3` daily, one ERA5 year each. This needs almost no CPU, keeps exact provenance, and
runs on any host. The phone builds the bundle with the **same pure builder** (`packages/bundle`) that
makes the recorded and replay bundles, then runs the engine as before. API usage still scales with
sites, not users.

**Measured on Cloudflare after deploying (2026-11-30):** even storing responses verbatim went over the
limit at first: 18–50 ms per run. The fix:
- snapshots are stored and served as framed bytes (a magic line, a JSON header with each body's byte
  length, then the bodies untouched; `packages/bundle/src/snapshot-codec.ts`);
- bodies are read with one native call instead of a chunk loop;
- each section runs in its own invocation. The crons (UTC) are space `*/10 * * * *`, sky and ens
  `5,25 * * * *` (sky at :05, ens at :25), and clim `35 3,4,5 * * *` (one year per hour).

Measured over several runs each (2026-11-30 to 12-01):
- space 4.0–7.6 ms of CPU;
- sky 4.0–7.1 ms, but 11.7 in two of its four regular :05 runs (cause unknown);
- ens 4.6–6.3 ms, including a genuinely new ECMWF run (6.3);
- one clim year 4.5–6.9 ms.

That is close to the ~4–6 ms floor every run has. The phone decodes the framed format and still reads the
older JSON one. Details: `.claude/knowledge/environment/cloudflare-workers-cpu.md`.

### Revision in Phase 4 (2026-12-03): point shards and the live catalog

Open-Meteo bills per location (≈ 47 weighted calls per site a day) and Worker CPU grows with the bytes a run
moves, so the forecast-site count is capped by cost, not by design: **62 sites** now, at most **93**.
- **Two catalogs.** The live catalog `data/sites/forecast-sites.json` (with a `siteSetVersion`, from
  `pipelines/destinations`) is what the Worker fetches for and what `npm run bundles` copies to the phone's
  `sites.json`. Recorded and replay bundles keep the frozen 31-site `data/sites/seed-sites.json`: their raw
  captures cover only those points.
- **Point shards.** Every Open-Meteo section is split into shards of at most 31 sites (catalog order), the size
  whose CPU was measured, one shard per section and cron invocation. Ids follow from the catalog size
  (`sectionIdsFor`): `sky`, `sky2`, `sky3`; `ens`, `ens2`, `ens3`; `clim1`, `clim1b`, `clim1c` … `clim3c`. Shard 1
  keeps the ids from before, so stored values stay valid. Space stays one section.
- **Schedule** (UTC; since 2026-12-25 clim has no cron of its own and runs at 03/04/05 in idle cloud slots, `climMinutes` in
  `scheduled.ts`; before that, 3 crons): space `*/10 * * * *`; cloud `5,15,25,35,45,55 * * * *` (sky shards at
  :05/:15/:45, ens shards at :25/:35/:55); clim `7,17,27 3,4,5 * * *` (year by hour, shard by minute). A slot whose
  shard the catalog does not use does nothing. Each ens shard downloads only when its own meta shows a new
  ECMWF run, and keeps its run metadata paired with its own data.
- **Budgets.** At most one Open-Meteo section a minute (≤ ~158 weighted calls against the 600-a-minute limit; a
  run over 500 is refused). Expected ≈ 2,940 calls a day at 62 sites and ≈ 4,410 at 93, against a hard stop of
  4,500 (45 % of the free tier). KV writes ≈ 270–330 a day at 62 sites (worst ≤ 594), ≈ 330–420 at 93 (worst ≤ 747).
  Counted in `apps/worker/src/scheduled.ts` and its tests.
- **Phone.** It asks for every shard its `sites.json` implies and builds each site's sky only from its own
  shard (provenance `om-gem`, `om-gem-2`, …), so a missing or stale shard makes only its own sites "Can't tell"
  or aged, with a disclosure; it is never filled from another shard. `/v1/status` reads KV metadata only.
- **Catalog rebuilds.** Each shard's KV metadata keeps a hash of its points; when a rebuilt catalog changes them,
  the shard counts as absent and is fetched again at its own slot (sky, ens) or the next idle slot (clim; not after the next ensemble run or
  the next day), so the phone is not left rejecting old batches.
- **Bootstraps only in idle slots** (2026-12-03, Phase 5): a space tick that also bootstrapped a section measured
  11–19 ms of CPU, so absent or changed sections are fetched only in cloud slots the catalog does not use (:45 and
  :55 at 62 sites), one per invocation, clim shards first. All 11 sections fill within 3 h of a deploy. With no idle
  slot (93 sites) the space tick bootstraps and goes over 10 ms.
- **Site provenance.** For the live catalog the bundle cites the catalog's own `sources` (the Geofabrik OSM
  extract with its data timestamp, CPCAD, Ontario's Provincial Park Regulated, Parks Canada) and says how many
  sites are the hand-checked seed list and how many were labelled by rules from OSM tags. Recorded and replay
  bundles keep the seed record (Overpass, hand-picked).

**Cost of this choice:** the server-side alert loop (§8, Phase 5) needs compute that Workers Free
can't give. It will be decided in Phase 5 (GitHub Actions or another free batch runner). D1 and R2
are not used in Phase 2; KV holds the snapshots.

## 2. Stack

| Concern | Choice (version at 2026-11-29) | Why | Rejected |
|---|---|---|---|
| Front end | **Vite 8 + React 19 + TypeScript**, static SPA | One map screen with no SEO needs. A static build is portable to any host. | Next.js: SSR/RSC add nothing to a client-side map app |
| Map | **MapLibre GL JS 6.20** (BSD-3) + **OpenFreeMap** vector tiles, our own dark style | No key; commercial OK; good mobile performance | Mapbox/Google (terms, keys); Leaflet (no vector styling) |
| Map fallback | Protomaps PMTiles extract (Ontario z0–13 ≈ 1.2 GB) on R2 | First-party, if OpenFreeMap fails | GitHub Releases (no CORS) |
| Bottom sheet & motion | Custom sheet with fixed detents on **motion 14** | Exact native feel, fixed heights | vaul (unmaintained since Dec 2024) |
| Astronomy | **suncalc 2.1.4** (BSD-2) | Small, accurate to ~0.1° | astronomy-engine (bigger; kept as a check in tests) |
| Validation | **zod 4** at every trust boundary | Provider schemas churn (SWPC 2026) | — |
| API / scheduler / push | **Cloudflare Worker** (Hono 4) + Cron Triggers | Real 10-min cadence, no cold starts, $0, no non-commercial clause | Vercel Hobby (15-min + jitter, beta, non-commercial); Render (sleeps, no cron) |
| Operational DB | **Cloudflare D1** (SQLite), portable SQL only | Next to the Worker; fits the write budget with the packed layout | Supabase (account's 2 free projects already used by HomeFund and Macronaut, as far as I know; please confirm); Neon on the hot path (CU-hours) |
| Hot state | **Workers KV** (latest bundle and space-weather snapshot) | 288 writes/day at 5-min cadence; the limit is 1,000 | — |
| Cold archive | R2 (daily NDJSON.gz of bundles) | Replay for verification | Needs a check on whether R2 needs a card |
| Heavy batch fallback | **GitHub Actions** job running the same TS packages, POSTing results to the Worker | No CPU cap. Used only if the Phase 2 CPU spike fails. | — |
| Offline data pipelines | **Python 3.12** (osmium, geopandas, rasterio, aacgmv2) run locally/CI, output static files | Best geospatial tooling; runs offline, monthly | — |
| Tests | **Vitest 5** (engine, providers with recorded fixtures), **Playwright 1.65** (default headless Chromium, iPhone viewport) | — | — |

**Binding risk: Workers Free gives 10 ms of CPU per invocation.**
- Mitigations: the bundle builder avoids parsing the 920 KB OVATION file on the server (the PWA
  fetches OVATION directly in expedition mode, since SWPC allows CORS), and work is split across
  cron invocations.
- **Phase 2 opens with a spike** that measures real CPU per tick. If it fails: (1) move the weather
  tick to GitHub Actions, then (2) Workers Paid at about $5/month (the first spend, which needs the
  user's OK).

## 3. Repository layout (npm workspaces)

```
aurora/
├─ apps/
│  ├─ web/                 PWA (Vite + React). UI only: no forecasting logic.
│  │  ├─ src/map/          MapLibre setup, style, layers, markers
│  │  ├─ src/sheet/        bottom sheet, detents, briefing, timeline strip
│  │  ├─ src/expedition/   expedition mode
│  │  ├─ src/state/        app-state machine, preferences store (device-local)
│  │  ├─ src/data/         bundle/drive-time clients, freshness, offline cache
│  │  └─ src/sw/           service worker
│  └─ worker/              Cloudflare Worker: API, crons, push, D1 migrations
├─ packages/
│  ├─ core/                PURE TypeScript, no I/O, runs in browser/Worker/Node
│  │  ├─ method/           m0 config (every tunable, versioned)
│  │  ├─ geo/              AACGM lookup, haversine, origin-cell rounding
│  │  ├─ astro/            darkness and moon classes (suncalc)
│  │  ├─ visibility/       kpReq models (interface + kpReq-v0)
│  │  ├─ probability/      scenario pairing (forecast + climatological members), sensitivity range
│  │  ├─ uncertainty/      confidence factors
│  │  ├─ window/           arrival, window search, leave-by
│  │  ├─ ranking/          states (policy-v0), ordering
│  │  ├─ alerts/           alert rules, hysteresis (pure)
│  │  ├─ explain/          "why this destination", "what could go wrong"
│  │  └─ types/            Bundle, Site, Scenario, Provenance, Evaluation
│  ├─ providers/           adapters behind interfaces; each with fixtures and schema tests
│  │  ├─ spaceweather/     swpc (kp-forecast, kp-1m, rtsw, alerts, ovation), gfz (kp, hp30 ensemble)
│  │  ├─ weather/          open-meteo (forecast, ensemble, historical); eccc (later)
│  │  ├─ routing/          ors (matrix, directions); osrm (fallback); straight-line
│  │  └─ climatology/      historical Kp + cloud trajectories → climatological scenario sets (build-time)
│  └─ verification/        Brier, log loss, reliability bins, ROC, bootstrap (pure)
├─ pipelines/              Python, offline
│  ├─ destinations/        OSM + CPCAD + ON parks → sites.json, candidate tiles
│  ├─ light/               light-pollution sampling per candidate
│  └─ aacgm/               1° AACGM lookup grid
└─ docs/
```

**Dependency rule:** `core` imports nothing from `providers`, `apps` or any I/O. `providers` map
external data into `core/types`. Apps compose the two. CI enforces it with an ESLint
import-boundary rule.

## 4. Provider interfaces (replaceable without touching the engine)

```ts
interface ActivityForecastProvider {          // GFZ, SWPC, future others
  id: string;
  fetch(now: Date): Promise<Result<ActivityScenarioSet>>;   // scenarios + provenance
}
interface SkyForecastProvider {               // Open-Meteo, ECCC, MET Norway…
  id: string;
  fetch(sites: SitePoint[], horizonH: number): Promise<Result<Map<SiteId, SkyScenarioSet>>>;
}
interface NowcastProvider { fetch(): Promise<Result<Nowcast>> }            // L1, OVATION
interface RoutingProvider {
  matrix(origin: CellCentre, targets: SitePoint[]): Promise<Result<DriveTimes>>;
  route(origin: CellCentre, target: SitePoint): Promise<Result<RouteGeometry>>;
}
interface KpRequiredModel { id: string; kpReq(site: SiteFacts, slot: SlotContext): KpBand }
```

`Result` is `{ ok: true, value, provenance } | { ok: false, reason, provenance }`. **There are no
defaults on failure.** A missing input becomes "Can't tell yet" further downstream.

## 5. The forecast bundle (server → client contract)

`GET /v1/bundle?region=on` returns:

```jsonc
{
  "schema": 1, "bundleId": "on-2026-11-30T02:17Z", "region": "on",
  "issuedAt": "...", "methodVersion": "m1", "methodStatus": "experimental",
  "slotStart": "2026-11-30T02:00Z", "slotMinutes": 30, "slots": 72,
  "activity": { "scenarios": [{ "id": "gfz-0", "kind": "forecast", "kp3h": [/*24 blocks*/] }, …,
                              { "id": "clim-17", "kind": "climatology", "kp3h": [ … ] }],
                "weights": { "forecast": "per-member", "lambdaAct": "by lead (m0)" },
                "provenance": [ … ], "regime": [ "short", … ] },
  "sites": [{ "id": "on-0142", "lat": 45.94, "lon": -81.48, "name": "…", "mlat": 55.0,
              "horizonDeg": 3, "sky": "bortle~2", "access": "public-parking-hours-unknown",
              "cloud": { "scenarios": [{ "id": "gem", "w": 0.5, "ceff": "base64 int8[72]" }, …],
                         "provenance": [ … ] } }],
  "watches": [ … ],           // SWPC alerts/watches, verbatim text + link
  "attribution": [ … ]
}
```

Darkness and moon are **not** shipped: they are computed on the device from lat/lon/time. The size
is about 300 sites × (3 sky scenarios × 72 bytes) plus metadata, roughly 150–300 KB gzipped
(to be measured in Phase 2). The ECMWF ENS members (51) are fetched only for the user's shortlist
through `GET /v1/sky-ensemble?sites=…` (server-cached for 6 h).

**Caching:**
- `Cache-Control: max-age=300` with an ETag.
- The service worker uses network-first for the bundle, falling back to its cached copy, and the UI
  computes freshness from `issuedAt` and the component provenance, never from the HTTP cache.

## 6. Destinations and forecast sites

- **Candidates** (thousands): legal stopping places from OSM (parking, viewpoints, beaches, boat
  launches, picnic sites, rest areas). Hard safety excludes apply (DATA_SOURCES §5). Each candidate
  is tagged with its protected area, its per-site access status (verified or unknown; never a blanket rule by park type), light-pollution estimate, water-to-north score
  and access label. They ship as static 2° GeoJSON tiles with a version id, licensed ODbL.
- **Forecast sites** (≤ 300): clusters of the best candidates in ~10–15 km areas. Weather is
  fetched per site, and every candidate in a cluster inherits its site's forecast. The UI marker is
  the best candidate in the cluster.
- **Discovery** is POI-first: legal stop first, then darkness. Dark gaps with no known stop appear
  only as "dark, no known public place to stop".

## 7. Drive times and routing

- The device rounds its origin to the **nearest 0.05° grid point** (~4–5 km, core `roundToCell`). Only
  that point is sent, and only when the user turns on "Road drive times" (off by default).
- `GET /v1/drive-times?cell=…&set=<candidateSetVersion>`: the Worker checks D1 for the cell. On a
  miss, it calls the **ORS matrix** once (≤ 3,500 elements: candidates in the straight-line
  prefilter plus 144 ring samples for the approximate drive-time area), stores the result for 30 days
  and returns it.
- `GET /v1/route?cell=…&site=…` returns the route geometry, cached per (cell, site).
- **Fallbacks:** ORS → OSRM demo (only after asking the operators; ≤ 1 req/s) → straight-line
  estimate, labelled "straight-line estimate, routing unavailable".
- Turn-by-turn navigation is handed off to Apple/Google Maps with a **destination-only** link.
- The ORS key is a Worker secret. A global daily budget counter in D1 refuses new cells at 90% of the
  quota with a clear UI message.

## 8. Alerts and Web Push

### Revision in Phase 5 (2026-12-03): activity-only alerts

The full-engine loop described further down cannot run on Workers Free: building the bundle alone costs ~120 ms of
CPU against a 10 ms limit (§1, Phase 2 revision). The owner decided on an **activity-only server trigger** instead.
The design below is what is built; the original design after it stays as the target if the server ever gets compute.

- **What the server knows:** a Kp threshold per device, computed on the phone (the lowest `kpReq` at magnetic midnight
  among sites within the user's max drive), plus quiet hours, a nightly cap of 1–3 and the push subscription.
  **No location, cell or site is ever sent or stored.**
- **Device registry (KV, no D1):**
  - `device:<id>` holds the SHA-256 of the device secret (never the secret), the alert settings, tonight's alert
    state and the health fields. It expires after 45 days without use; a re-sync renews it at most weekly.
  - `devices:index` lists the ids with their registration day, so the tick needs no `list()`.
  - Endpoints: `POST /v1/devices` → `{deviceId, deviceSecret}` (secret shown once), then, with
    `Authorization: Bearer <deviceSecret>`: `PUT /v1/devices/:id/alerts`, `GET /v1/devices/:id`
    (`{lastCheckedAt, lastSentAt, healthy}`), `POST /v1/devices/:id/test` (3 a day), `DELETE /v1/devices/:id`.
    `GET /v1/push/public-key` gives the VAPID public key.
  - Limits: 6 devices in all and 3 new a day, both global (no per-IP storage); 3 setting changes a day per device.
    An unchanged re-sync costs no KV write. `p256dh` must be a point on P-256 (checked by importing it).
  - Devices whose pushes have failed for 48 h, or that never had a push accepted 48 h after registering, are evicted.
  - Optional `REGISTRATION_CODE` secret: when set, registering needs it; `GET /v1/push/public-key` says whether.
    Without it, someone with real browser subscriptions can still hold every device slot.
- **alert-tick** has its own cron (minutes `2-59/10`, the 4th of the account's 5 triggers).
  - It reads the stored `snap:space` value and decodes only the SWPC Kp forecast JSON and its 3-day text, merged by
    the builder's own rule (`packages/bundle/src/swpc-kp.ts`).
  - It computes tonight's value: the maximum forecast Kp over the 3-h blocks left in tonight's dark hours (21:00–05:00
    Toronto), and during those hours the latest observed or estimated Kp.
  - Then it applies `alerts-a1` (methodology §10.3) per device.
  - Stale data (forecast older than 24 h, observation feed older than 30 min) gives no value and never fires.
  - At most 4 pushes per invocation, failed attempts included. The rest spill to the next tick, in an order that
    rotates; failing devices go last and back off exponentially. One device's error never stops the others.
  - SWPC's `estimated` Kp (the current block) is called an "SWPC estimate", never observed.
- **Push:** RFC 8291 aes128gcm and RFC 8292 VAPID (ES256), WebCrypto only (`apps/worker/src/webpush.ts`).
  - Tested against the RFC 8291 §5 example byte for byte.
  - Subscriptions are accepted only for Apple, Google, Mozilla and Microsoft push hosts.
  - The payload is declarative (`{web_push: 8030, notification: {title, body, navigate, tag}}`) with the same fields
    repeated at the top level for the service worker, plus `kind`, `night` and `policy`.
  - Topic `night-<date>`, tag `aurora-<date>`. 404/410 delete the subscription.
- **What the notification says:** activity only. "Activity is forecast to reach your threshold tonight. Open Aurora to
  check clouds." Clouds, darkness and the moon are judged by the app when it opens, never by the server.
- **Budgets:** the KV writes per day are counted in `apps/worker/src/devices.ts` (`KV_BUDGET`). Worst case for alerts
  and outcome reports is ≤ 264. Adding the cron's worst case at 62 sites (594) and the ORS stop (50 misses, ≤ 100)
  gives ≤ 958 of 1,000; a test computes the sum from the constants.
- **Other Phase 5 endpoints:**
  - `GET /v1/ovation` streams SWPC's OVATION JSON through unread.
  - `POST /v1/devices/:id/outcomes` (device secret) takes opt-in outcome reports: site id, night and answers, no
    position. One key per device and night, 3 writes each, nights up to 2 days back; no `list()` on this path.
  - `GET /v1/admin/outcomes?night=` needs `ADMIN_TOKEN`.

Original design (deferred):

- **Device registration:**
  - `POST /v1/devices` returns `{deviceId, deviceSecret}`. Only a hash of the secret is stored.
  - `PUT /v1/devices/:id/alerts` sends `{subscription, prefs, originCell}`.
  - `DELETE` erases the device, its subscription and its prefs.
- **alert-tick** (*/10): load the latest bundle, then for each subscribed device run `core` on the
  sites inside its radius (drive times from the cell cache), apply the `core/alerts` hysteresis
  against `alerts_sent`, and send.
- **Push:** VAPID with a WebCrypto implementation in the Worker. `web-push` relies on Node
  `createECDH`, which is unverified on Workers. The private key is a Worker secret.
  - The payload is ≤ 4 KB, uses the declarative format (iOS 18.4+) plus a service-worker
    `push` handler, and always shows a notification.
  - Topic coalescing per (device, night). 410 responses delete the subscription.
- **iOS facts that shape this:**
  - Push works only for Home Screen installs (16.4+), and permission must come from a tap.
  - There is no background sync, so every decision is made server-side.
  - Screen Wake Lock in standalone mode needs 18.4+.
- **Health:** each device shows "alerts healthy, last checked HH:MM". The subscription is re-synced
  on every app open.

## 9. Data model (D1, portable SQL)

```
devices(id PK, secret_hash, created_at, last_seen_at)
alert_prefs(device_id PK→devices, origin_cell, max_drive_min, min_state, min_pct NULL,
            min_window_min, latest_hour NULL, quiet_start, quiet_end, daily_cap, updated_at)
push_subscriptions(device_id PK→devices, endpoint, p256dh, auth, created_at, last_ok_at)
alerts_sent(id PK, device_id, night_key, site_id, state, sent_at, kind)   -- dedupe and hysteresis
drive_time_cache(cell, set_version, engine, payload BLOB, created_at, PRIMARY KEY(cell,set_version,engine))
ingest_runs(id PK, provider, product, url, retrieved_at, issued_at, status, error, payload_sha256, r2_key)
bundle_issues(bundle_id PK, region, issued_at, method_version, r2_key, site_count)
site_forecast_hot(bundle_id, site_id, packed BLOB, PRIMARY KEY(bundle_id, site_id))  -- T1, 7 days
evaluations(id PK, kind['shown','alerted','systematic'], bundle_id, site_id, window_start,
            window_end, lead_min, p_raw, p_m0, p_low, p_high, evm_min, confidence, state,
            method_version, policy_version, components_json)                       -- T2
outcome_reports(id PK, site_id, window_start, reported_at, eye ['yes','no'], camera
            ['yes','no','na'], sky ['clear','partly','clouded'], moon_visible, notes NULL)
verification_bins(component, region, lead_bin, p_bin, month, n, hits, sum_sq_err)   -- T3
```

**Budgets:**
- About 17–34k D1 row writes/day at 300 sites, against a limit of 100k/day.
- T1 hot data is about 20 MB and is pruned daily.
- T2 is about 105 MB/year; a new D1 database is started each year.
- Ingest payloads go to R2 for replay.

## 10. Security and privacy

- **Secrets:** ORS key, VAPID private key and admin token are Worker secrets (`wrangler secret`).
  Local development uses `.dev.vars`, which is git-ignored. Nothing secret ships in `apps/web`.
- **Validation:** zod on every request body, query and provider payload. Out-of-range coordinates
  and unknown cells are rejected.
- **Authorisation:** device endpoints require the device secret, compared in constant time with the
  hash. Deny by default. Admin and ingest endpoints require the admin token.
- **Rate limits:**
  - Per IP for `/v1/drive-times` and `/v1/devices`, using the Workers rate-limiting binding. Its
    availability on Free is not yet verified; the fallback is a D1 counter.
  - As built (Phase 5): `/v1/drive-times` keeps a per-isolate, in-memory per-IP brake. `/v1/devices` uses global
    caps held in KV (10 devices, 5 new a day), and outcome reports use a per-night cap and a per-isolate brake. No
    IP is stored anywhere.
  - Device secrets are 32 random bytes. KV keeps their SHA-256, compared in constant time. The admin token is
    compared the same way, both sides hashed, and an unset token denies everyone.
  - The global ORS budget guard (§7).
- **Logs:** ids, cells and counts only. No IPs, coordinates finer than a cell, subscriptions or
  secrets.
- **Errors:** generic messages to clients; detail goes to Worker logs.
- **Location:** raw GPS stays on the device. The server sees 0.05° cells. Outcome reports carry a
  site id, not a position.

## 11. PWA and offline

- Manifest: `display: standalone`, dark `background_color`, `viewport-fit=cover`, safe-area
  padding, `black-translucent` status bar, and splash images.
- **Service worker (hand-written):**
  - App shell: cache-first, versioned per deploy.
  - Map tiles: stale-while-revalidate with an LRU cap.
  - Bundle: network-first, then the cached copy, **always shown with its age**.
  - Past the hard freshness limit, estimates are withheld (Can't tell, "offline since …").
- `navigator.storage.persist()` is requested to reduce eviction. Preferences can be exported as a
  code.

## 12. Observability

Worker logs feed per-tick summaries: CPU ms, rows written, provider status, bundle size.
`GET /v1/status` (public) shows the last successful ingest per provider and the bundle age. The
status pill and the "Sources" section read it.

## 13. Testing strategy

| Layer | What | Tool |
|---|---|---|
| core | Every rule in FORECASTING_METHODOLOGY. These are fixed-input tests: pairing vs a hand-computed case, persistence (no 1−Π(1−p) inflation), arrival never before departure + drive, hard staleness → Can't tell, the drive-time scaling of states, hysteresis | Vitest |
| providers | Recorded real responses (fixtures dated and stored in `fixtures/`), schema drift → typed failure | Vitest |
| worker | API auth, validation, cache paths, budgets, D1 migrations | Vitest + Miniflare |
| web | Sheet detents, marker → briefing, stale banner, offline, no layout shift (bounding boxes stable across states), iPhone viewport | Playwright (default headless Chromium) |
| verification | Brier, reliability and bootstrap against known textbook cases | Vitest |

New tests must be seen to fail once, by breaking the code on purpose.

## 14. Environments and deploy

- **Local:** `npm run dev` runs Vite plus `wrangler dev` with local D1/KV, and providers in fixture
  mode by default. Live mode is opt-in through an env flag.
- **Production:** Cloudflare (Workers + Static Assets, D1, KV, optionally R2). Deploys go through
  `wrangler deploy` from CI on `main` once the repo has a remote.
- **First-time setup (needs the user):** a Cloudflare account, an ORS API key, VAPID keys
  (generated locally), and optionally Aurorasaurus permission.
