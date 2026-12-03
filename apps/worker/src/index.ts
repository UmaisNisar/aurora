// Aurora's Worker: serves the PWA (Workers Static Assets) and /v1. It never builds bundles (far over the
// 10 ms CPU of Workers Free); the cron stores provider responses verbatim and the phone builds the bundle.
// Contract: packages/bundle/src/snapshot.ts.
import { pointsFor, sectionRequests } from '../../../packages/bundle/src/requests.ts';
import { sectionIdsFor } from '../../../packages/bundle/src/snapshot.ts';
// The live catalog (validated by `npm run bundles`, which writes the same sites to the phone's sites.json).
import catalog from '../../../data/sites/forecast-sites.json';
import { runAlertTick } from './alerts.ts';
import { createApp } from './app.ts';
import { pusherFor } from './devices.ts';
import { CRONS, runScheduled } from './scheduled.ts';
import type { Bindings, Deps } from './types.ts';

type WorkerEnv = Omit<Bindings, 'AURORA_KV'> & { AURORA_KV: KVNamespace };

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
  scheduled: (controller, env, ctx) => {
    const at = new Date(controller.scheduledTime);
    // The alert tick has its own cron (minutes 2-59/10), so it never shares an invocation's 10 ms with a section.
    if (controller.cron === CRONS.alerts) return ctx.waitUntil(runAlertTick(env.AURORA_KV, deps, at, pusherFor(env, deps), env.APP_URL ?? ''));
    ctx.waitUntil(runScheduled(env.AURORA_KV, deps, at));
  },
} satisfies ExportedHandler<WorkerEnv>;
