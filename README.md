# Aurora

A trustworthy aurora-hunting companion: a map-first PWA that tells you whether a drive is worth
it, where to go, and when to arrive. It never promises a sighting it can't support.

**Status:** Phase 1 (foundation) built and under hands-on testing. The app runs the experimental
`m0` method on recorded and replay data only; there is no live data yet.

```
npm install
npm run dev        # http://localhost:5173 (builds data/bundles from data/raw first)
npm run dev:lan    # same, reachable from a phone on the same Wi-Fi (plain http: no location, no offline/install)
npm test           # all unit and scenario tests
npm run e2e        # iPhone-viewport end-to-end tests (Playwright, bundled headless Chromium)
npm run probe      # print the engine's results for every bundle
```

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
