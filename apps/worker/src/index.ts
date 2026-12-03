// Aurora's Worker: serves the PWA (Workers Static Assets) and /v1. It never builds bundles (far over the
// 10 ms CPU of Workers Free); the cron stores provider responses verbatim and the phone builds the bundle.
// Contract: packages/bundle/src/snapshot.ts.
import { pointsFor, sectionRequests } from '../../../packages/bundle/src/requests.ts';
import { sectionIdsFor } from '../../../packages/bundle/src/snapshot.ts';
// The live catalog (validated by `npm run bundles`, which writes the same sites to the phone's sites.json).
import catalog from '../../../data/sites/forecast-sites.json';
import { createApp } from './app.ts';
import { runScheduled } from './scheduled.ts';
import type { Bindings, Deps } from './types.ts';

interface WorkerEnv {
  AURORA_KV: KVNamespace;
  ORS_API_KEY?: string;
}

const points = pointsFor(catalog.sites);
const deps: Deps = {
  sectionRequests,
  points,
  sections: sectionIdsFor(points.length),
  fetch: (input, init) => fetch(input, init),
  now: () => new Date(),
  log: (line) => console.log(line),
};

const app = createApp(deps);

export default {
  fetch: (request, env, ctx) => app.fetch(request, env satisfies Bindings, ctx),
  scheduled: (controller, env, ctx) => ctx.waitUntil(runScheduled(env.AURORA_KV, deps, new Date(controller.scheduledTime))),
} satisfies ExportedHandler<WorkerEnv>;
