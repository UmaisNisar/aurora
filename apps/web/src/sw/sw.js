/* Aurora service worker (hand-written). vite.config.ts turns this template into dist/sw.js at build
 * time, filling in the build version and the app-shell file list. Production builds only.
 *
 * - App shell: cache-first, one cache per build version; old versions are deleted on activate.
 * - /data/bundles/*: network-first with the cached copy as the offline fallback. These are recorded
 *   and replay files; the UI always labels them as not live. Only direct (not redirected) JSON
 *   responses are cached, and after each successful index.json fetch, cached bundles that the
 *   index no longer lists are deleted.
 * - OpenFreeMap tiles, TileJSON and glyphs: stale-while-revalidate, capped at TILE_MAX entries,
 *   least recently used first out.
 * Nothing here sends anything anywhere; it only caches what the app already requests.
 */
const VERSION = '__AURORA_VERSION__';
const SHELL = /** @type {string[]} */ (JSON.parse('__AURORA_SHELL__'));
const SHELL_CACHE = `aurora-shell-${VERSION}`;
const DATA_CACHE = 'aurora-data-v2';
const TILE_CACHE = 'aurora-tiles-v1';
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
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('aurora-shell-') && k !== SHELL_CACHE) || (k.startsWith('aurora-data-') && k !== DATA_CACHE)).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === TILE_HOST) return event.respondWith(tiles(event));
  if (url.origin !== sw.location.origin) return;
  if (url.pathname.startsWith('/data/bundles/')) return event.respondWith(networkFirst(req));
  if (req.mode === 'navigate') return event.respondWith(fromShell('/index.html', req));
  if (SHELL.includes(url.pathname)) return event.respondWith(fromShell(url.pathname, req));
});

async function fromShell(path, req) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(path)) ?? fetch(req);
}

const INDEX_PATH = '/data/bundles/index.json';
const cacheableJson = (res) => res.ok && !res.redirected && res.type === 'basic' && (res.headers.get('content-type') ?? '').includes('json');

async function networkFirst(req) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const res = await fetch(req);
    if (cacheableJson(res)) {
      await cache.put(req, res.clone());
      if (new URL(req.url).pathname === INDEX_PATH) await pruneData(cache, res.clone());
    }
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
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
    return path !== INDEX_PATH && !files.has(path);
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
