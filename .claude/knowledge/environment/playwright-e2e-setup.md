# Playwright e2e: block only https, render MapLibre with SwiftShader, cap workers at 4

**When this matters:** writing or debugging `apps/web/e2e`, or any headless screenshot of the map.

- **Block external requests with `page.route('https://**', …)` only** (`e2e/helpers.ts` `isolate`).
  - An earlier predicate route intercepted everything and "continued" localhost. Under load it
    occasionally failed MapLibre's worker-script fetch, the map never loaded, and marker tests failed
    about 2 times in 150 runs.
  - The dev server is plain http, so an https-only glob leaves it untouched while keeping the tests
    offline. Aborted requests still fire `request` events, which the privacy tests rely on.
- **`--use-angle=swiftshader`** in `launchOptions.args`. With Chromium's default headless GL backend
  the map rendered partly blank.
- **`workers: 4`.** With 11 parallel software-WebGL maps, marker taps timed out.
- **Use the default bundled headless Chromium.** The cached `chromium-headless-shell` build was
  already present on this machine. Never use the `msedge` channel here (a machine-wide issue, not
  specific to Aurora).
- **Types:** `apps/web/tsconfig.json` does not include `e2e/`, so `npm run typecheck` doesn't cover
  the specs. ESLint does.
- **Bundles first:** e2e reads `data/bundles`, which is generated. The `pree2e` script builds it.

- **Service-worker requests bypass `page.route`.** In the real SW offline test
  (`e2e/sw-offline.spec.ts`, `vite preview`), the SW's own map-tile fetches reached the internet.
  That spec blocks DNS for everything but localhost and asserts that no https request completes.
- **CDP CPU throttling (`Emulation.setCPUThrottlingRate`) does not slow Web Workers.** The live
  bundle build, which runs in a Web Worker, measured the same at 1× and 4×. Phone build time is
  therefore unmeasured.

**How we found out:** Phase 1 e2e work, 2026-11-30. The flake was traced through a Playwright trace
showing the failed worker fetch, fixed in `e2e/helpers.ts`, then run 153 times without a failure.
