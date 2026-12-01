# Phase 2 — Data integration (approved 2026-11-30: "commit phase 1 and do full phase 2")

Phase 1 committed as `b81dc53` on `phase-0/architecture`. Phase 2 works on `phase-2/data-integration`.

## Goal
The app runs on **live** data with the real age of every input. Broken or stale providers produce
"Can't tell", never a number. Method stays `m0` (experimental); Strong/Exceptional stay disabled.

## Evidence that changed the design (measured 2026-11-30, before any Phase 2 code)
- `buildRecorded` takes **~2.4 s** in Node and makes a **1.6 MB** bundle. ~4.4 s of a 5.1 s profile
  is `hourlyToSlots` re-parsing every timestamp of each long climatology series (~900 calls).
- JSON parse alone: Open-Meteo forecast 0.2 ms, ensemble 0.7 ms, ERA5 climatology 3 × 1 ms,
  GFZ definitive Kp 1990–now 7 ms.
- Workers Free allows 10 ms CPU per invocation. Even optimised, a full build won't fit reliably.
- Open-Meteo weighted cost per call (its `x-ratelimit-cost` header): forecast 31, ECMWF ensemble 158,
  ERA5 climatology 31 per year (93 per day for 3 years). Free tier: 10,000/day.

**Decision (coordinator, evidence-driven, keeps $0 and portability):** the server **fetches and
stores raw provider responses** (no parsing; near-zero CPU) as three section snapshots. The **phone
builds the bundle** with the same pure builder that makes recorded and replay bundles. Contract:
`packages/bundle/src/snapshot.ts`. Consequence to flag: Phase 5's server-side alert loop will need
compute (GitHub Actions or similar), to be decided then.

## Constraints carried over
- $0 absolute: Workers Free only; no R2; **no D1 in Phase 2** (KV is enough, and remote D1
  migrations would need the owner to run them). Workers Paid is not approved.
- One cron trigger (`*/10`) that branches by minute, to use as little of the account as possible.
- KV writes ≤ ~200/day (limit 1,000): one write per section per fetch run.
- Open-Meteo ≤ ~1,500/day: forecast hourly (744), ensemble only on a new run (~632), climatology daily (93).
- Precise location never leaves the device. ORS (when keyed) gets only a 0.05° cell centre, and the
  UI copy says so. No ORS key exists yet → routing reports `unavailable`, straight-line stays.
- No invented data. Live provenance uses origin `live`; a failed fetch keeps the last good response
  with its old `retrievedAt`, so it ages into stale/Can't tell honestly.

## Ownership
| Owner | Folders |
|---|---|
| Coordinator | root config, `packages/core/src/types/`, `packages/bundle/src/snapshot.ts`, docs, plan, integration, deploy, final validation |
| Data agent (backend-developer) | `packages/bundle/` (except snapshot.ts), `packages/providers/`, `scripts/`, `data/` |
| Worker agent (backend-developer) | `apps/worker/` |
| Web agent (frontend-developer), wave 2 | `apps/web/src/**`, `apps/web/vite.config.ts`, `apps/web/public` |
| Test agent (test-engineer), wave 3 | `apps/web/e2e/`, cross-package failure-injection tests |

## Steps
| # | Change | Who | Wave |
|---|---|---|---|
| 1 | `.gitattributes` (LF; raw data and fixtures byte-exact). A real `git clone` of b81dc53 checked out 19 raw files as CRLF. | coordinator | done |
| 2 | `packages/bundle`: pure builder (no `node:` imports) from an in-memory raw source; `scripts/build-bundle.ts` becomes a thin Node wrapper; recorded/replay bundles rebuild byte-identical (except issuedAt). Fix `hourlyToSlots` cost. `buildLive(snapshots, sites, kpHistory, now)` with origin `live`. `sectionRequests` + `pointsFor`. Compact Kp-history static asset for activity climatology (earlier years only). RawStore verifies sha256 on load. `npm run bundle:live` CLI (fetch → snapshot files → bundle). | data agent | 1 |
| 3 | `apps/worker` (Hono, Workers Static Assets serving `apps/web/dist`): `*/10` cron → space; minute 10 → sky (ensemble only on a new run); 03:30 → clim; KV one key per section; `GET /v1/snapshot/:section` (ETag, Cache-Control), `GET /v1/status`, `GET /v1/drive-times?cell=` (ORS when `ORS_API_KEY` is set, KV cache 30 d, daily budget guard; else 503 `unavailable`). Handler tests with in-memory fakes (vitest-pool-workers needs Vitest 4); one `wrangler dev` smoke test. | worker agent | 1 |
| 4 | Web live mode: "Live" source (default when the server answers), fetch snapshots with ETag, build on device (Web Worker if > 100 ms under 4× CPU throttle), SW network-first with cached fallback, "offline since", ages, Can't tell past hard limits. Vite dev proxy `/v1` → local Worker. Privacy copy for drive times. | web agent | 2 |
| 5 | Failure injection (each provider down / malformed / stale / 429) → Can't tell or reduced confidence, never a number; e2e for live, stale and offline. | test agent | 3 |
| 6 | Review (`code-reviewer`), fixes, docs (architecture §1/§2/§5/§14, data sources, roadmap), knowledge entries. | coordinator | 3 |
| 7 | Deploy to Cloudflare Free (needs `npx wrangler login` by the owner): measure real CPU per tick, KV writes, payload sizes; iPhone test over https. | coordinator + owner | 4 |

## Gate
Live data on the phone with correct ages; broken providers → Can't tell, never a number; real CPU,
KV writes and Open-Meteo cost measured and recorded in `.claude/knowledge/`. ORS live only once the
owner has a key.
