# Phase 2 — Data integration (DRAFT, awaiting owner approval)

## Goal
The app runs on **live** data. A scheduled job fetches NOAA SWPC, GFZ and Open-Meteo, builds the
forecast bundle with full provenance, and serves it. The phone shows the real age of every input;
broken or stale providers produce "Can't tell", never a number. Method stays `m0` (experimental);
Strong/Exceptional stay disabled (Phase 3).

## Constraints carried over
- $0 absolute. Workers Paid ($5/mo) is **not** approved. R2 is out of scope (as far as I know, enabling it
  asks for a payment method; unverified). Every service used must be free with no card.
- Cloudflare is a candidate under test, not a dependency: the bundle builder is plain TS that also
  runs as a Node CLI, so a GitHub Actions or any-static-host path stays open.
- Precise location stays on-device. The server never receives a position; drive times stay
  straight-line on-device until 2b, and then only a 0.05° cell centre is sent.
- No invented data. Live bundles carry per-component provenance exactly like recorded ones.

## Split by what needs the owner
**2a — no accounts, no keys (can start on approval).** Everything runs locally: providers call the
public endpoints from this PC, the Worker runs under `wrangler dev` (local workerd with local
D1/KV; to be confirmed on first run that it needs no login).

**2b — needs two free accounts the owner creates:** Cloudflare (Workers Free) and openrouteservice.
Deploys the spike to measure real CPU, turns on ORS drive times, and gives an https URL, which is
what finally makes location, Add to Home Screen, offline and Wake Lock testable on the iPhone.

## Ownership
| Owner | Folders |
|---|---|
| Coordinator | root config, `packages/core/src/types/`, docs, plan, integration, final validation |
| Data agent (backend-developer) | `packages/providers/`, new `packages/bundle/` (builder moved out of `scripts/`), `scripts/` |
| Worker agent (backend-developer) | new `apps/worker/` |
| Web agent (frontend-developer) | `apps/web/src/{data,sw,chrome}`, `apps/web/vite.config.ts` |
| Test agent (test-engineer) | `apps/web/e2e/`, cross-package failure-injection tests |

## Steps (2a)
| # | Change | Size | Who |
|---|---|---|---|
| 1 | Move the bundle builder from `scripts/build-bundle.ts` into `packages/bundle` (pure: raw responses in, bundle out). `scripts/` and the Worker both call it. Recorded/replay bundles must still rebuild byte-identical. | ~300 moved | data agent |
| 2 | Live provider paths: SWPC (Kp forecast, Kp 1m, rtsw `active:true`, alerts/watches), GFZ (Kp + Hp30 ensembles, hourly-shift aware), Open-Meteo (POST batches + rate shaper). zod schema drift → typed failure. Fixtures for broken shapes, 404, empty, stale. | ~500 | data agent |
| 3 | `apps/worker` (Hono): cron `spaceweather-tick` (*/10) and `weather-tick` (hourly) → KV latest bundle; D1 `ingest_runs` with per-provider status; `GET /v1/bundle` (ETag, max-age 300), `GET /v1/status`. Per-tick CPU and payload logging. Tests on Miniflare. | ~700 | worker agent |
| 4 | Node CLI `npm run bundle:live` writing a live bundle file: the portable fallback, and a way to check live data without the Worker. | ~80 | data agent |
| 5 | Web live mode: accept `mode: 'live'`, fetch `/v1/bundle` (Vite proxies to the local Worker so the phone on Wi-Fi works), SW network-first with cached fallback, ages from `issuedAt` + provenance, soft/hard limits, "offline since …", Can't tell past hard limit. Recorded/replay picker stays. | ~400 | web agent |
| 6 | Failure injection: each provider down / malformed / stale in turn → correct Can't tell or reduced confidence, never a number from missing data. e2e for live mode, stale and offline. | ~400 | test agent |
| 7 | Local CPU measurement per tick (indicative only; workerd locally ≠ Cloudflare's metering). Review, fix, report. | — | coordinator + code-reviewer |

## Steps (2b, after the accounts exist)
| # | Change |
|---|---|
| 8 | Deploy the Worker + static app to Cloudflare Free. Measure real CPU per tick, bundle size, KV/D1 writes. If CPU fails 10 ms: move the weather tick to GitHub Actions (free) posting to the Worker. No paid fallback. |
| 9 | ORS proxy: `GET /v1/drive-times?cell=` with D1 per-cell cache (30 days), daily budget guard at 90%, straight-line fallback labelled. Key stored as a Worker secret only. |
| 10 | iPhone test over https: location, install, offline, Wake Lock. Record budgets in the knowledge base. |

## Gate (from the roadmap)
Live data on the phone with correct ages; deliberately broken providers produce Can't tell, never a
number; CPU and write budgets measured on real Cloudflare and recorded in `.claude/knowledge/`.
2a alone ends at: all of that locally, except the real-CPU measurement and ORS.

## Risks
- `@cloudflare/vitest-pool-workers` may lag Vitest 5. Fallback: test the Worker's handlers as plain
  functions with in-memory KV/D1 fakes, plus one `wrangler dev` smoke test.
- Open-Meteo free tier counts each location × model. 31 sites hourly fits; the rate shaper and a
  daily counter guard it.
- Cloudflare's 10 ms CPU limit is the binding risk; it can only be measured after 2b's deploy.

## New dependencies (dev unless noted)
`wrangler` (local Worker runtime), `hono` (Worker runtime dep). Both well-known and maintained.
