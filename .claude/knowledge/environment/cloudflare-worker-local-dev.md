# Local Cloudflare Worker: no login needed, trigger crons via /cdn-cgi, test with Vitest 5 fakes

**When this matters:** running or testing `apps/worker` locally.

- **`wrangler dev` (local mode) runs without a Cloudflare login**, with local KV under
  `apps/worker/.wrangler/`. Only deploy needs `npx wrangler login`. `.wrangler/` is git-ignored and
  ESLint ignores it too (its build output produced 142 lint errors before that).
- **Trigger the cron with `/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*`, not `/__scheduled`.**
  - With Workers Static Assets and `run_worker_first: ["/v1/*"]`, the assets layer answers
    `/__scheduled` with `index.html`, so the Worker never sees it.
- **`@cloudflare/vitest-pool-workers` 0.23 requires Vitest 4**; this repo uses Vitest 5. Worker
  handlers are tested as plain functions with an in-memory KV fake (`apps/worker/src/test-helpers.ts`)
  and a stubbed `fetch`.
- **Typecheck the Worker with `@cloudflare/workers-types` only.** Adding `node` types hides Node-only
  code. `@aurora/providers` and `@aurora/bundle` must stay free of `node:` imports; FTP lives in
  `scripts/lib/fetch-node.ts`, and `scripts/bundle-purity.test.ts` guards this.
- **Don't put locations in URLs.** Workers Logs (`observability.enabled`) record request URLs, so
  `/v1/drive-times` takes the cell in a POST body.

**How we found out:** Phase 2 worker smoke test and review, 2026-11-30.
