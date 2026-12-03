/* Aurora service worker (hand-written). vite.config.ts turns this template into dist/sw.js at build
 * time, filling in the build version and the app-shell file list. Production builds only.
 *
 * - App shell: cache-first, one cache per build version; old versions are deleted on activate.
 * - /data/bundles/*: network-first with the cached copy as the offline fallback. These are recorded
 *   and replay files; the UI always labels them as not live. Only direct (not redirected) JSON
 *   responses are cached, and after each successful index.json fetch, cached bundles that the
 *   index no longer lists are deleted.
 * - /v1/snapshot/*: network-first; the last good copy (one per section) answers when the network fails
 *   or the server errors, marked with X-Aurora-Fallback so the app says "Offline". 304s pass through.
 * - Other /v1 routes are never cached or touched: GET /v1/status, and POST /v1/drive-times (non-GET
 *   requests are skipped first thing in the fetch handler).
 * - /data/candidates/*: candidate-stop tiles (static OSM-derived data, no forecast in them). Network-first
 *   in their own cache, the cached copy only when the network fails; after each successful index.json,
 *   cached tiles the index no longer lists are deleted. They are never precached with the shell.
 * - OpenFreeMap tiles, TileJSON and glyphs: stale-while-revalidate, capped at TILE_MAX entries,
 *   least recently used first out.
 * - push: always shows a notification (iOS revokes push for a worker that doesn't). The payload is the declarative
 *   Web Push format { web_push: 8030, notification: { title, body, navigate, tag } }; a payload that can't be read
 *   still shows a generic, activity-only notice. notificationclick focuses the app (or opens it) at the main view.
 * Nothing here sends anything anywhere; it only caches what the app already requests.
 */
const VERSION = '__AURORA_VERSION__';
const SHELL = /** @type {string[]} */ (JSON.parse('__AURORA_SHELL__'));
const SHELL_CACHE = `aurora-shell-${VERSION}`;
const DATA_CACHE = 'aurora-data-v2';
const LIVE_CACHE = 'aurora-live-v1';
/** Inputs for building live bundles; the index never lists them, so pruning must keep them. */
const STATIC_DATA = ['/data/bundles/sites.json', '/data/bundles/kp-history.json'];
const TILE_CACHE = 'aurora-tiles-v1';
const CAND_CACHE = 'aurora-cand-v1';
const CAND_INDEX = '/data/candidates/index.json';
const TILE_HOST = 'tiles.openfreemap.org';
const TILE_MAX = 300;

/** @type {ServiceWorkerGlobalScope} */
const sw = /** @type {any} */ (self);

sw.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => sw.skipWaiting()));
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('aurora-shell-') && k !== SHELL_CACHE) || (k.startsWith('aurora-data-') && k !== DATA_CACHE) || (k.startsWith('aurora-live-') && k !== LIVE_CACHE) || (k.startsWith('aurora-cand-') && k !== CAND_CACHE)).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === TILE_HOST) return event.respondWith(tiles(event));
  if (url.origin !== sw.location.origin) return;
  if (url.pathname.startsWith('/v1/snapshot/')) return event.respondWith(snapshotFirst(req, url.pathname));
  if (url.pathname.startsWith('/v1/')) return; // status and drive times: always the network, never cached
  if (url.pathname.startsWith('/data/bundles/')) return event.respondWith(networkFirst(req));
  if (url.pathname.startsWith('/data/candidates/')) return event.respondWith(networkFirst(req, CAND_CACHE));
  if (req.mode === 'navigate') return event.respondWith(fromShell('/index.html', req));
  if (SHELL.includes(url.pathname)) return event.respondWith(fromShell(url.pathname, req));
});

async function fromShell(path, req) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(path);
  if (!hit) return fetch(req);
  // A host may answer /index.html with a redirect to / (Cloudflare's static assets do), so the cached copy can be
  // a redirected response, which browsers refuse for a page load (ERR_FAILED). Serve a fresh, unredirected copy.
  return hit.redirected ? new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers: hit.headers }) : hit;
}

const INDEX_PATH = '/data/bundles/index.json';
const cacheableJson = (res) => res.ok && !res.redirected && res.type === 'basic' && (res.headers.get('content-type') ?? '').includes('json');
// Snapshots are served as text/plain (framed) or JSON (legacy); the page tells them apart by their bytes.
const cacheableSnapshot = (res) => res.ok && !res.redirected && res.type === 'basic';

async function networkFirst(req, cacheName = DATA_CACHE) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (cacheableJson(res)) {
      await cache.put(req, res.clone());
      const path = new URL(req.url).pathname;
      if (path === INDEX_PATH) await pruneData(cache, res.clone());
      if (path === CAND_INDEX) await pruneCandidates(cache, res.clone());
    }
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
}

/** Keyed by path, so the page's If-None-Match header never splits the cache. */
async function snapshotFirst(req, path) {
  const cache = await caches.open(LIVE_CACHE);
  let res = null;
  try {
    res = await fetch(req);
    if (res.status < 500) {
      if (cacheableSnapshot(res)) await cache.put(path, res.clone());
      return res;
    }
  } catch {
    // offline: fall through to the cached copy
  }
  const hit = await cache.match(path);
  if (!hit) {
    if (res) return res;
    return Response.error();
  }
  const headers = new Headers(hit.headers);
  headers.set('X-Aurora-Fallback', '1');
  return new Response(hit.body, { status: 200, headers });
}

/** Deletes cached bundles that the latest index no longer lists. A bad index prunes nothing. */
async function pruneData(cache, indexRes) {
  let files;
  try {
    const rows = await indexRes.json();
    if (!Array.isArray(rows)) return;
    files = new Set(rows.map((r) => (r && typeof r.file === 'string' ? `/data/bundles/${r.file}` : null)).filter(Boolean));
  } catch {
    return;
  }
  if (files.size === 0) return;
  const keys = await cache.keys();
  await Promise.all(keys.filter((k) => {
    const path = new URL(k.url).pathname;
    return path !== INDEX_PATH && !STATIC_DATA.includes(path) && !files.has(path);
  }).map((k) => cache.delete(k)));
}

/** Deletes cached candidate tiles that the latest candidate index no longer lists. A bad index prunes nothing. */
async function pruneCandidates(cache, indexRes) {
  let files;
  try {
    const idx = await indexRes.json();
    if (!idx || !Array.isArray(idx.tiles)) return;
    files = new Set(idx.tiles.map((t) => (t && typeof t.file === 'string' ? `/data/candidates/${t.file}` : null)).filter(Boolean));
  } catch {
    return;
  }
  if (files.size === 0) return;
  const keys = await cache.keys();
  await Promise.all(keys.filter((k) => {
    const path = new URL(k.url).pathname;
    return path !== CAND_INDEX && !files.has(path);
  }).map((k) => cache.delete(k)));
}

/** Re-inserting moves an entry to the end of keys(), so the front of the list is least recently used. */
async function touch(cache, req, res) {
  await cache.delete(req);
  await cache.put(req, res);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - TILE_MAX)).map((k) => cache.delete(k)));
}

async function tiles(event) {
  const req = event.request;
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  const update = fetch(req).then(async (res) => {
    if (res.ok) await touch(cache, req, res.clone());
    return res;
  });
  if (!hit) return update;
  const copy = hit.clone();
  event.waitUntil(update.catch(() => touch(cache, req, copy)));
  return hit;
}

const FALLBACK_NOTE = { title: 'Aurora', body: 'Activity update. Open Aurora to check clouds.', tag: 'aurora' };

/** The declarative payload's notification fields, checked; anything missing falls back to the generic notice. */
function readPush(data) {
  let n;
  try {
    n = data ? data.json()?.notification : null;
  } catch {
    n = null;
  }
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
  return { title: text(n?.title, 80) ?? FALLBACK_NOTE.title, body: text(n?.body, 240) ?? FALLBACK_NOTE.body, tag: text(n?.tag, 64) ?? FALLBACK_NOTE.tag };
}

sw.addEventListener('push', (event) => {
  const n = readPush(event.data);
  event.waitUntil(sw.registration.showNotification(n.title, { body: n.body, tag: n.tag, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png' }));
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Always the main view, never a URL from the payload: the app opens on the briefing as it stands now.
  const main = new URL('/', sw.location.origin).href;
  event.waitUntil(sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => new URL(c.url).origin === sw.location.origin);
    if (open) return open.focus().then((c) => (c && 'navigate' in c && c.url !== main ? c.navigate(main) : c));
    return sw.clients.openWindow(main);
  }));
});
