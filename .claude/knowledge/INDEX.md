# Knowledge base

Table of contents for this project's descriptive knowledge: quirks, gotchas, recipes, and the
reasons behind odd-looking code. Read the lines relevant to your task, then open the entry.
How to add one: `README.md` in this folder, or run `/learn`.

Each line: `- [Title](category/file.md) - one sentence saying when this matters.`

## Codebase

- [NOAA SWPC feeds changed shape in 2026](codebase/swpc-feeds-changed-in-2026.md) - before reading any SWPC Kp, solar-wind or alert feed, or building a replay from SWPC history.
- [SWPC watches have no "Valid To:"; validity is per UTC day](codebase/swpc-watch-validity-is-per-day.md) - when parsing watches/warnings, or a storm watch has no effect on the state.
- [GFZ forecast files update hourly; 2 of 3 are shifted off the 3-h grid](codebase/gfz-forecast-files-are-hourly-and-shifted.md) - when reading GFZ Kp/Hp30 ensembles, especially from a scheduled job.
- [Keep each forecast paired with the files that date it](codebase/run-metadata-must-stay-paired.md) - when changing the worker's keep-previous logic or how the builder sets issuedAt.
- [Open-Meteo bills variables × models per location](codebase/open-meteo-cost-weights.md) - before adding a variable or model to an Open-Meteo request, or changing the site count.
- [Site ids and catalog order are contracts; mapped hours mean "may be closed"](codebase/site-ids-and-order-are-contracts.md) - before rebuilding the destination pipeline, touching site-ids.json, or changing access-label rules.
- [Seed-site magnetic latitude is computed only up to 2028-12-01](codebase/magnetic-latitude-dates-run-out.md) - when live shows Can't tell everywhere, sites change, or after mid-January 2029.

## Debugging

- [Run the engine on the real bundles](debugging/run-the-engine-on-real-bundles.md) - after any engine or pipeline change: `npm run probe` caught honesty bugs that unit tests missed.
- [Have an independent reviewer break the code](debugging/have-someone-else-break-the-code.md) - when judging whether new tests really pin the forecasting rules.

## Environment

- [TypeScript is pinned to 6.0.3](environment/typescript-pinned-to-6.md) - when upgrading TypeScript/ESLint or npm install fails with ERESOLVE.
- [Playwright e2e: block only https, SwiftShader, 4 workers](environment/playwright-e2e-setup.md) - when writing or debugging e2e tests, SW tests, or measuring performance headless.
- [Local Cloudflare Worker: no login, /cdn-cgi cron trigger, Vitest 5 fakes](environment/cloudflare-worker-local-dev.md) - when running or testing `apps/worker` locally.
- [A Windows clone rewrites raw captures unless .gitattributes marks them -text](environment/raw-data-line-endings.md) - when cloning on Windows, adding captures, or bundles differ between machines.
- [Workers Free CPU: what actually costs CPU, measured](environment/cloudflare-workers-cpu.md) - before touching how the Worker reads or stores bodies, adding a section, or when tail shows cpuTime near 10 ms.
- [Cloudflare redirects /index.html; a cached redirect breaks SW page loads](environment/cloudflare-index-html-redirect-breaks-sw.md) - when changing the service worker's shell caching or moving hosts.

## Decisions

- [The server stores raw responses; the phone builds the bundle](decisions/server-stores-raw-phone-builds-bundle.md) - before moving work onto the server, choosing a host, or planning the alert loop.
