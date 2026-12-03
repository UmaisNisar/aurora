import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// Recorded and replay bundles live in the repo's data/bundles (owned by the data pipeline).
// Dev: served at /data/bundles/<name>.json. Build: copied to dist/data/bundles/.
const BUNDLES_DIR = fileURLToPath(new URL('../../data/bundles/', import.meta.url));
const SAFE_NAME = /^[\w.-]+\.json$/; // flat file names only: no slashes, so no traversal

function bundlesPlugin(): Plugin {
  return {
    name: 'aurora-bundles',
    configureServer(server) {
      server.middlewares.use('/data/bundles', (req, res, next) => {
        let name: string;
        try {
          name = decodeURIComponent((req.url ?? '').split('?')[0]?.replace(/^\//, '') ?? '');
        } catch {
          return next();
        }
        if (!SAFE_NAME.test(name)) return next();
        const file = path.join(BUNDLES_DIR, name);
        if (!existsSync(file)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      if (!existsSync(BUNDLES_DIR)) return;
      for (const name of readdirSync(BUNDLES_DIR)) {
        if (!SAFE_NAME.test(name)) continue;
        this.emitFile({ type: 'asset', fileName: `data/bundles/${name}`, source: readFileSync(path.join(BUNDLES_DIR, name)) });
      }
    },
  };
}

// The hand-written service worker (src/sw/sw.js) gets this build's version and app-shell list.
// Data bundles are left out of the precache: the worker fetches them network-first.
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const SW_TEMPLATE = fileURLToPath(new URL('./src/sw/sw.js', import.meta.url));

function publicFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? publicFiles(path.join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`],
  );
}

function serviceWorkerPlugin(): Plugin {
  return {
    name: 'aurora-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      // The template is hashed too, so a change to the worker's own code also gets a new version.
      const hash = createHash('sha256').update(readFileSync(SW_TEMPLATE));
      const files: string[] = [];
      for (const [name, out] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        if (name.endsWith('.map') || name.startsWith('data/')) continue;
        files.push(`/${name}`);
        hash.update(name).update(out.type === 'chunk' ? out.code : out.source);
      }
      for (const name of publicFiles(PUBLIC_DIR)) {
        // public/data (candidate tiles, megabytes) is data, not shell: the worker serves it network-first.
        if (name.startsWith('data/')) continue;
        files.push(`/${name}`);
        hash.update(name).update(readFileSync(path.join(PUBLIC_DIR, name)));
      }
      if (!files.includes('/index.html')) this.error('aurora-sw: index.html missing from the bundle');
      const source = readFileSync(SW_TEMPLATE, 'utf8')
        .replace('__AURORA_VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__AURORA_SHELL__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  plugins: [react(), bundlesPlugin(), serviceWorkerPlugin()],
  build: { target: 'es2022', sourcemap: false },
  // The live build worker (src/live/live.worker.ts) is a module worker.
  worker: { format: 'es' },
  // Dev: the API comes from the local Worker (`npm run dev:worker`). Production serves both from one origin.
  server: { proxy: { '/v1': 'http://127.0.0.1:8787' } },
});
