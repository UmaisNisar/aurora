# Cloudflare answers /index.html with a redirect, and a cached redirect breaks offline page loads

**When this matters:** changing how `apps/web/src/sw/sw.js` caches or serves the app shell, moving the web app
to another host, or "the app won't open offline / after reload" on a deployed build.

- Cloudflare's static assets serve `/index.html` as a 307 redirect to `/`. The service worker's install step
  (`cache.addAll(SHELL)`) follows it and stores the final response, which is marked `redirected: true`.
- Browsers refuse a redirected response as the answer to a navigation, so every page load served from that
  cache failed with `net::ERR_FAILED`. Online and offline alike, from the first deploy until the fix.
- Fix (`fromShell` in `sw.js`): if the cached copy is `redirected`, answer with a fresh
  `new Response(hit.body, { status, statusText, headers })`, which is not marked redirected.
- `vite preview` doesn't redirect, so the e2e suite passed throughout. `e2e/sw-offline.spec.ts` now adds a preview
  plugin that 307-redirects `/index.html` to `/` like Cloudflare does. Without the `sw.js` fix that test fails
  with ERR_FAILED; with it, it passes.
- A phone that installed the broken worker gets the fixed one on its next online load. If the installed iPhone
  app shows a blank or failed page, opening it once online (or removing it and adding it to the Home Screen
  again) recovers it.

**How we found out:** Phase 2 deployment testing, 2026-11-30. A headless Chromium check against
`aurora.aurora-hunt.workers.dev` failed on the offline reload. The cached `/index.html` showed `redirected: true`.
After the fix and a redeploy, the same check passed: Live, then "Offline — data from …", then back online.
