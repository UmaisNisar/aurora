// The real service worker, offline: a production build (vite build → vite preview, so sw.js is registered),
// the /v1 API answered by a local stub from the recorded capture (through preview's /v1 proxy), then the
// network cut with context.setOffline after the worker has cached the snapshots.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { build, preview, type Plugin, type PreviewServer } from 'vite';
import { seed, sheet } from './helpers.ts';
import { SNAPSHOT_CONTENT_TYPE } from '../../../packages/bundle/src/snapshot-codec.ts';
import { CAPTURE_NEWEST, CAPTURE_SECTIONS as SECTIONS, captureCatalog, captureFramed } from './live-fixture.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG = join(ROOT, 'vite.config.ts');
let out = '';
let api: Server | null = null;
let web: PreviewServer | null = null;
let origin = '';
const served: string[] = [];

const freePort = () => new Promise<number>((resolve) => {
  const s = createNetServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); });
});

test.describe.configure({ mode: 'serial' });
// Requests the service worker makes itself (map tiles) bypass Playwright routing, so only DNS keeps the test
// off the internet: every host except this machine fails to resolve.
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] } });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  out = mkdtempSync(join(tmpdir(), 'aurora-e2e-sw-'));
  await build({ root: ROOT, configFile: CONFIG, logLevel: 'warn', build: { outDir: out, emptyOutDir: true } });
  // The capture covers the 31 seed sites only: ship those as sites.json, whatever the live catalog holds.
  writeFileSync(join(out, 'data/bundles/sites.json'), JSON.stringify(captureCatalog()));
  const bodies = new Map(SECTIONS.map((s) => [`/v1/snapshot/${s}`, captureFramed(s)]));
  api = createServer((req, res) => {
    const body = bodies.get(req.url ?? '');
    served.push(`${req.url} ${body ? 200 : 503}`);
    if (!body) return res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"unavailable"}');
    res.writeHead(200, { 'content-type': SNAPSHOT_CONTENT_TYPE, etag: `"${req.url}"` }).end(body);
  });
  await new Promise<void>((resolve) => api!.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const port = await freePort(); // parallel runs (e.g. --repeat-each) each get their own preview server
  // Like Cloudflare's static assets, answer /index.html with a redirect to /, so the worker caches a redirected
  // response; a navigation served from it fails (ERR_FAILED) unless the worker serves a clean copy.
  const cloudflareLikeIndex: Plugin = {
    name: 'index-html-redirect',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/index.html') return next();
        res.writeHead(307, { location: '/' });
        res.end();
      });
    },
  };
  web = await preview({ root: ROOT, configFile: CONFIG, logLevel: 'warn', plugins: [cloudflareLikeIndex], build: { outDir: out }, preview: { port, strictPort: true, proxy: { '/v1': target } } });
  origin = `http://localhost:${port}`;
});

test.afterAll(async () => {
  await web?.close();
  await new Promise((resolve) => (api ? api.close(resolve) : resolve(null)));
  if (out) rmSync(out, { recursive: true, force: true });
});

test('offline after the service worker cached the snapshots: "Offline — data from …" and the data stays', async ({ page, context }) => {
  await context.route('https://**', (route) => route.abort()); // map tiles and fonts: never the internet
  const swHttps: string[] = []; // https requests that completed
  context.on('requestfinished', (r) => { if (r.url().startsWith('https:')) swHttps.push(r.url()); });
  await page.clock.setFixedTime(new Date(Date.parse(CAPTURE_NEWEST) + 10 * 60_000));
  await seed(page, undefined, { defaults: true });
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, { timeout: 30_000 });
  // Now controlled: this load's snapshot requests go through the worker, which keeps a copy of each.
  await page.reload();
  await expect(page.locator('.pill__detail')).toHaveText(/^Live · data from /);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('aurora-live-v1')).keys()).length), { timeout: 30_000 }).toBe(SECTIONS.length);
  expect(served.filter((s) => s.endsWith(' 200')).length).toBeGreaterThanOrEqual(SECTIONS.length);
  const before = (await sheet(page).locator('.sheet__header .collapsed').textContent()) ?? '';
  expect(before).toMatch(/\S/);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.pill__detail')).toHaveText('Offline — data from 10:00 PM');
  await expect(sheet(page).locator('.sheet__header .collapsed')).toHaveText(before);
  await expect.poll(() => page.getByRole('region', { name: /^Map of home/ }).getByRole('button').count()).toBeGreaterThan(5);
  expect(swHttps).toEqual([]); // nothing reached the internet, from the page or the worker
});
