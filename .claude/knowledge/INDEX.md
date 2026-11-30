# Knowledge base

Table of contents for this project's descriptive knowledge: quirks, gotchas, recipes, and the
reasons behind odd-looking code. Read the lines relevant to your task, then open the entry.
How to add one: `README.md` in this folder, or run `/learn`.

Each line: `- [Title](category/file.md) - one sentence saying when this matters.`

## Codebase

- [NOAA SWPC feeds changed shape in 2026](codebase/swpc-feeds-changed-in-2026.md) - before reading any SWPC Kp, solar-wind or alert feed, or building a replay from SWPC history.
- [SWPC watches have no "Valid To:"; validity is per UTC day](codebase/swpc-watch-validity-is-per-day.md) - when parsing watches/warnings, or a storm watch has no effect on the state.
- [GFZ forecast files update hourly; 2 of 3 are shifted off the 3-h grid](codebase/gfz-forecast-files-are-hourly-and-shifted.md) - when reading GFZ Kp/Hp30 ensembles, especially from a scheduled job.

## Debugging

- [Run the engine on the real bundles](debugging/run-the-engine-on-real-bundles.md) - after any engine or pipeline change: `npm run probe` caught honesty bugs that unit tests missed.
- [Have an independent reviewer break the code](debugging/have-someone-else-break-the-code.md) - when judging whether new tests really pin the forecasting rules.

## Environment

- [TypeScript is pinned to 6.0.3](environment/typescript-pinned-to-6.md) - when upgrading TypeScript/ESLint or npm install fails with ERESOLVE.
- [Playwright e2e: block only https, SwiftShader, 4 workers](environment/playwright-e2e-setup.md) - when writing or debugging e2e tests or headless map screenshots.

## Decisions
