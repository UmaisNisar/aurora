// Builds the live bundle off the main thread: fetches the section snapshots (the multi-MB JSON is parsed
// here, not on the UI thread), rebuilds only when one changed, and checks the result like any bundle.
import { buildLive, sectionIdsFor, type KpHistoryFile, type SiteCatalog } from '@aurora/bundle';
import { validateBundle } from '../data/validate.ts';
import { liveNowMs, newestRetrievedAt } from './now.ts';
import type { LiveMessage, RefreshRequest } from './protocol.ts';
import { LiveSync, nextStep } from './sync.ts';

// The app's tsconfig uses the DOM lib (WebWorker's clashes with it), so the worker scope is typed by hand.
const scope = self as unknown as { postMessage(m: LiveMessage): void; onmessage: ((e: MessageEvent<RefreshRequest>) => void) | null };
const BASE = `${import.meta.env.BASE_URL}data/bundles/`;
const sync = new LiveSync((input, init) => fetch(input, init));
let statics: Promise<{ sites: SiteCatalog; kp: KpHistoryFile }> | null = null;
let built = false;
let queue: Promise<void> = Promise.resolve();

async function getJson(name: string): Promise<unknown> {
  const res = await fetch(BASE + name, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.json();
}

function loadStatics() {
  statics ??= Promise.all([getJson('sites.json'), getJson('kp-history.json')]).then(([sites, kp]) => {
    const s = sites as Partial<SiteCatalog> | null;
    const k = kp as Partial<KpHistoryFile> | null;
    if (!s || !Array.isArray(s.sites) || !k || k.schema !== 1 || typeof k.values !== 'string') throw new Error('site list or Kp history malformed');
    return { sites: s as SiteCatalog, kp: k as KpHistoryFile };
  });
  statics.catch(() => { statics = null; }); // retry on the next refresh
  return statics;
}

const post = (m: LiveMessage) => scope.postMessage(m);

async function refresh(req: RefreshRequest): Promise<void> {
  // The catalog decides which point shards exist: only those are asked for (another id would be a 400).
  const { sites, kp } = await loadStatics();
  const active = sectionIdsFor(sites.sites.length);
  const r = await sync.refresh(req.sections.filter((s) => active.includes(s)));
  const snapshots = sync.snapshots();
  const step = nextStep(built, r, snapshots.length);
  if (step === 'unavailable') {
    built = false;
    return post({ type: 'unavailable', notUpdating: r.notUpdating, empty: Object.values(r.outcomes).every((o) => o === 'missing') });
  }
  if (step === 'unchanged') return post({ type: 'unchanged', notUpdating: r.notUpdating });
  const newest = newestRetrievedAt(snapshots);
  const t0 = performance.now();
  const bundle = buildLive(snapshots, sites, kp, new Date(liveNowMs(req.deviceNowMs, newest)).toISOString());
  const buildMs = performance.now() - t0;
  const check = validateBundle(bundle);
  if (!check.ok) return post({ type: 'error', reason: `built bundle rejected: ${check.reason}` });
  built = true;
  post({ type: 'bundle', bundle: check.bundle, newestRetrievedAt: newest, notUpdating: r.notUpdating, buildMs });
}

scope.onmessage = (e: MessageEvent<RefreshRequest>) => {
  if (e.data?.type !== 'refresh') return;
  // One refresh at a time, so two overlapping timers never race on the held snapshots.
  queue = queue.then(() => refresh(e.data)).catch((err: unknown) => post({ type: 'error', reason: err instanceof Error ? err.message : 'build failed' }));
};
