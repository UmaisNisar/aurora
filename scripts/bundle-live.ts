// Fetch every live section once, save the raw snapshots, and build a live bundle from them, exactly as
// the phone will. Usage: npm run bundle:live  (needs `npm run bundles` first for sites.json and kp-history.json)
// Writes data/live/snapshot-<section>.json and data/live/live-bundle.json (git-ignored).
// Public endpoints, no keys; only the fixed forecast-site coordinates (the live catalog) are sent. Every point shard
// is fetched back to back, so at 62+ sites a run can reach Open-Meteo's 600-a-minute limit; fetchRaw then waits. A failed fetch keeps the
// previous good entry from data/live (with its old retrievedAt), as the server does.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildLive, sectionIdsFor, isoZ, pointsFor, sectionRequests, toSnapshotEntry, type FetchFailure, type KpHistoryFile, type SiteCatalog, type Snapshot, type SnapshotEntry,
} from '../packages/bundle/src/index.ts';
import { fetchRaw, rateLimitInfo } from '../packages/providers/src/index.ts';
import { ROOT } from './lib/inputs.ts';

const BUNDLES = join(ROOT, 'data/bundles');
const LIVE = join(ROOT, 'data/live');
const readJson = <T>(path: string): T => {
  if (!existsSync(path)) throw new Error(`${path} is missing: run \`npm run bundles\` first`);
  return JSON.parse(readFileSync(path, 'utf8')) as T;
};

const catalog = readJson<SiteCatalog>(join(BUNDLES, 'sites.json'));
const kpHistory = readJson<KpHistoryFile>(join(BUNDLES, 'kp-history.json'));
const points = pointsFor(catalog.sites);
mkdirSync(LIVE, { recursive: true });

let total = 0;
const snapshots: Snapshot[] = [];
for (const section of sectionIdsFor(points.length)) {
  const file = join(LIVE, `snapshot-${section}.json`);
  const previous = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Snapshot) : null;
  const entries: SnapshotEntry[] = [];
  const failures: FetchFailure[] = [];
  for (const spec of sectionRequests(section, isoZ(Date.now()), points)) {
    const raw = await fetchRaw(spec.url, { ...(spec.form ? { form: spec.form } : {}), retries: 1, maxWaitMs: 70_000, timeoutMs: 60_000 });
    const cost = rateLimitInfo(raw.headers).cost;
    total += cost ?? 0;
    console.log(`${String(raw.status).padStart(3)} ${section.padEnd(6)} ${spec.key.padEnd(30)} ${String(raw.body.length).padStart(8)} B  ${spec.form ? `Open-Meteo cost ${cost ?? '?'} (estimated ${spec.estimatedCost})` : ''}`);
    if (raw.status === 200) entries.push(toSnapshotEntry(spec.key, raw));
    else {
      failures.push({ key: spec.key, reason: raw.status ? `HTTP ${raw.status}` : 'network error', at: raw.retrievedAt });
      const old = previous?.entries.find((e) => e.key === spec.key);
      if (old) entries.push(old);
    }
  }
  const snap: Snapshot = { schema: 1, section, fetchedAt: isoZ(Date.now()), entries, failures };
  writeFileSync(file, JSON.stringify(snap));
  snapshots.push(snap);
}
console.log(`Open-Meteo cost this run: ${total.toFixed(1)} (free tier: 10,000 per day)`);

const now = isoZ(Date.now());
const t0 = performance.now();
const bundle = buildLive(snapshots, catalog, kpHistory, now);
const ms = performance.now() - t0;
const text = JSON.stringify(bundle);
writeFileSync(join(LIVE, 'live-bundle.json'), text);
console.log(`\nlive-bundle.json: ${(Buffer.byteLength(text) / 1e6).toFixed(2)} MB, built in ${ms.toFixed(0)} ms at ${now}`);
for (const d of bundle.disclosure) console.log(`  - ${d}`);
const age = (iso: string | null) => (iso ? `${((Date.parse(now) - Date.parse(iso)) / 60_000).toFixed(0)} min` : '—');
console.log('\nprovenance (origin, retrieved, age, issued):');
for (const p of bundle.provenance) console.log(`  ${p.id.padEnd(16)} ${p.origin.padEnd(9)} ${p.retrievedAt ?? '—'}  ${age(p.retrievedAt).padStart(8)}  ${p.issuedAt ?? '—'}`);
