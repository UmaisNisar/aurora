// Raw captures → Bundle JSON files in data/bundles. Usage: npx tsx scripts/build-bundle.ts (npm run bundles)
// The builder itself is pure and lives in packages/bundle; this wrapper reads data/raw and data/sites and
// writes the recorded and replay bundles, plus the two inputs the phone needs to build a live bundle:
// kp-history.json (compact GFZ definitive Kp) and sites.json (the live catalog, data/sites/forecast-sites.json).
// Recorded and replay bundles keep the frozen seed catalog: their raw captures cover only those 31 points.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bundle } from '../packages/core/src/types/index.ts';
import {
  ACT_CLIM, REPLAYS, buildRecorded as buildRecordedFrom, buildReplay as buildReplayFrom, decodeKpHistory, encodeKpHistory, type KpHistory, type KpHistoryFile, type ReplayDef,
} from '../packages/bundle/src/index.ts';
import { RAW, ROOT, loadCatalog, loadKpHistory, loadLiveCatalog } from './lib/inputs.ts';
import { RawStore } from './lib/raw-store.ts';

let cached: { catalog: ReturnType<typeof loadCatalog>; kp: KpHistory } | null = null;
const inputs = () => (cached ??= { catalog: loadCatalog(), kp: loadKpHistory() });

/** `dir` is a folder in data/raw, e.g. "recorded-20261130T0300Z". */
export function buildRecorded(dir: string): Bundle {
  const { catalog, kp } = inputs();
  return buildRecordedFrom(new RawStore(join(RAW, dir)), dir, catalog, kp);
}

export function buildReplay(def: ReplayDef): Bundle {
  const { catalog, kp } = inputs();
  return buildReplayFrom(def, new RawStore(join(RAW, def.id)), catalog, kp);
}

/**
 * The compact Kp history the phone uses for activity climatology. A live bundle in year Y samples years
 * Y-30…Y-1 within ±30 days, so nothing before 1 Jan of (last year − 31) can ever be read once Y ≥ last year.
 * Checked on write: decoding must give back exactly the same values.
 */
export function compactKpHistory(kp: KpHistory): KpHistoryFile {
  const last = Math.max(...kp.byTime.keys());
  const from = Date.UTC(new Date(last).getUTCFullYear() - ACT_CLIM.yearsBack - 1, 0, 1);
  const file = encodeKpHistory(kp, from);
  const back = decodeKpHistory(JSON.parse(JSON.stringify(file)) as KpHistoryFile);
  const kept = [...kp.byTime].filter(([t]) => t >= from);
  if (back.byTime.size !== kept.length || kept.some(([t, v]) => back.byTime.get(t) !== v)) throw new Error('kp-history.json does not round-trip');
  return file;
}

function main() {
  const outDir = join(ROOT, 'data/bundles');
  mkdirSync(outDir, { recursive: true }); // git-ignored, so absent in a fresh clone
  const index: { file: string; mode: Bundle['mode']; label: string; referenceNow: string; summary: string }[] = [];
  const write = (b: Bundle, summary: string) => {
    const file = `${b.bundleId}.json`;
    const text = JSON.stringify(b);
    writeFileSync(join(outDir, file), text);
    const mb = Buffer.byteLength(text) / 1e6;
    console.log(`${file}: ${mb.toFixed(2)} MB${mb > 2 ? '  (over the 2 MB budget)' : ''}`);
    index.push({ file, mode: b.mode, label: b.label, referenceNow: b.referenceNow, summary });
  };
  const recorded = readdirSync(RAW).filter((d) => d.startsWith('recorded-')).sort().at(-1);
  if (recorded) write(buildRecorded(recorded), 'Real SWPC, GFZ and Open-Meteo responses recorded at one moment, replayed unchanged.');
  for (const def of REPLAYS) {
    if (existsSync(join(RAW, def.id, 'manifest.json'))) write(buildReplay(def), def.why);
    else console.log(`skipped ${def.id}: not captured`);
  }
  writeFileSync(join(outDir, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);
  // Inputs for live bundles built on the device (not listed in index.json: they are not bundles).
  const { kp } = inputs();
  for (const [file, data] of [['kp-history.json', compactKpHistory(kp)], ['sites.json', loadLiveCatalog()]] as const) {
    const text = JSON.stringify(data);
    writeFileSync(join(outDir, file), text);
    console.log(`${file}: ${(Buffer.byteLength(text) / 1e3).toFixed(0)} kB`);
  }
}
if (process.argv[1]?.endsWith('build-bundle.ts')) main();
