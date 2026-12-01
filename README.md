# Aurora

A trustworthy aurora-hunting companion: a map-first PWA that tells you whether a drive is worth
it, where to go, and when to arrive. It never promises a sighting it can't support.

**Status:** Phase 2 (live data) built and tested locally; not yet deployed. The app runs the
experimental `m0` method on live data (fetched by a Cloudflare Worker, built into a bundle on the
phone) and on recorded and replay data.

```
npm install
npm run dev:worker # local Cloudflare Worker on :8787 (no login); trigger a fetch with
                   #   curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*"
npm run dev        # http://localhost:5173 (proxies /v1 to the Worker; builds data/bundles first)
npm run dev:lan    # same, reachable from a phone on the same Wi-Fi (plain http: no location, no offline/install)
npm test           # all unit, scenario and failure-injection tests
npm run e2e        # iPhone-viewport end-to-end tests (Playwright, bundled headless Chromium)
npm run probe      # print the engine's results for every bundle
npm run bundle:live # fetch live data once into data/live/ and build a bundle (uses ~3% of Open-Meteo's free daily allowance)
```

Deploying: see [apps/worker/README.md](apps/worker/README.md) (needs `npx wrangler login` and a KV namespace).

What's in `data/` and where it came from: [data/README.md](data/README.md). Project lessons:
[.claude/knowledge/INDEX.md](.claude/knowledge/INDEX.md).

| Doc | What it covers |
|---|---|
| [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md) | Promise, flows, states, honesty rules, privacy |
| [docs/UX_DESIGN.md](docs/UX_DESIGN.md) | Map-first layout, sheet detents, app states, visual language |
| [docs/FORECASTING_METHODOLOGY.md](docs/FORECASTING_METHODOLOGY.md) | What the sighting chance means and how `m0` computes it; verification plan |
| [docs/TECHNICAL_ARCHITECTURE.md](docs/TECHNICAL_ARCHITECTURE.md) | Stack, modules, provider interfaces, bundle contract, data model, security |
| [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md) | Every data source: endpoint, licence, limits, verification status |
| [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md) | Phases, gates, decisions and owner actions |
| [docs/research/](docs/research/) | Phase 0 research notes with live-tested samples |
