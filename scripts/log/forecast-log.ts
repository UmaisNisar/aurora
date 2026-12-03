// The systematic forecast log (methodology §12.1): for every site, what the engine forecasts for the two
// standard windows at fixed leads, appended as JSONL for later verification against GFZ definitive Kp and
// ERA5 cloud. Runs on GitHub Actions (.github/workflows/forecast-log.yml); see scripts/log/README.md.
// Usage: npx tsx scripts/log/forecast-log.ts --out <dir> [--base <url>] [--now <iso>] [--due-at <iso>]
//   --now     the engine's reference time (default: the real time)
//   --due-at  the instant the due pairs are chosen for (default: --now); the workflow passes the time its gate ran
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildLive, decodeSnapshot, isoZ, sectionIdsFor, type KpHistoryFile, type SectionId, type SiteCatalog, type Snapshot } from '../../packages/bundle/src/index.ts';
import { evaluateSite } from '../../packages/core/src/index.ts';
import { ROOT } from '../lib/inputs.ts';
import { duePairs } from './due.mjs';
import { AT_SITE, RECORD_SCHEMA, siteOnlyPrefs, toRecord, type FetchFailureNote } from './record.ts';

export const DEFAULT_BASE = 'https://aurora.aurora-hunt.workers.dev';
const BUNDLES = join(ROOT, 'data/bundles');

/** Every section of the catalog from the deployed Worker, checked by the shared decoder. Failures are noted, never filled in. */
export async function fetchSnapshots(base: string, fetchFn: typeof fetch, sections: readonly SectionId[]): Promise<{ snapshots: Snapshot[]; failures: FetchFailureNote[] }> {
  const one = async (section: SectionId): Promise<Snapshot | FetchFailureNote> => {
    let reason = 'network error';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchFn(`${base}/v1/snapshot/${section}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) {
          reason = `HTTP ${res.status}`;
          if (res.status < 500) break; // 404: the server has no snapshot for it; retrying will not help
          continue;
        }
        return decodeSnapshot(new Uint8Array(await res.arrayBuffer()), section) ?? { section, reason: 'unreadable body' };
      } catch {
        reason = 'network error';
      }
    }
    return { section, reason };
  };
  const results = await Promise.all(sections.map(one));
  return {
    snapshots: results.filter((r): r is Snapshot => 'entries' in r),
    failures: results.filter((r): r is FetchFailureNote => !('entries' in r)),
  };
}

/**
 * `<out>/YYYY/MM/DD/HHMMSSZ.jsonl` for the run at `atIso` (UTC). One new file per run, so a commit only ever adds
 * files: the workflow refuses anything else, and a torn write can only affect its own run's file.
 */
export const runFile = (out: string, atIso: string) =>
  join(out, atIso.slice(0, 4), atIso.slice(5, 7), atIso.slice(8, 10), `${atIso.slice(11, 13)}${atIso.slice(14, 16)}${atIso.slice(17, 19)}Z.jsonl`);

/** Appends one JSON object per line (LF). Existing bytes are never touched; a torn last line is closed first. */
export function appendLines(file: string, objects: readonly unknown[]): void {
  if (!objects.length) return;
  mkdirSync(dirname(file), { recursive: true });
  let lead = '';
  if (existsSync(file) && statSync(file).size > 0) {
    const fd = openSync(file, 'r');
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, statSync(file).size - 1);
    closeSync(fd);
    if (last[0] !== 0x0a) lead = '\n';
  }
  appendFileSync(file, lead + objects.map((o) => JSON.stringify(o)).join('\n') + '\n', 'utf8');
}

const readJson = <T>(path: string): T => {
  if (!existsSync(path)) throw new Error(`${path.replace(ROOT, '.')} is missing: run \`npm run bundles\` first`);
  return JSON.parse(readFileSync(path, 'utf8')) as T;
};

export interface LogOptions {
  out: string;
  base?: string;
  now: Date;
  dueAt?: Date;
  fetchFn?: typeof fetch;
  bundlesDir?: string;
  clock?: () => Date;
}

export async function runLog(o: LogOptions): Promise<{ exitCode: number; written: number; file: string | null }> {
  const pairs = duePairs((o.dueAt ?? o.now).getTime());
  if (!pairs.length) return { exitCode: 0, written: 0, file: null };
  const clock = o.clock ?? (() => new Date());
  const referenceNow = isoZ(o.now.getTime());
  let file = runFile(o.out, referenceNow);
  if (existsSync(file)) file = file.replace(/\.jsonl$/, `-${process.pid}.jsonl`); // two runs in one second: never share a file
  let bundle;
  let siteSetVersion: string | null = null;
  let failures: FetchFailureNote[] = [];
  try {
    const dir = o.bundlesDir ?? BUNDLES;
    const catalog = readJson<SiteCatalog>(join(dir, 'sites.json'));
    const kp = readJson<KpHistoryFile>(join(dir, 'kp-history.json'));
    siteSetVersion = catalog.siteSetVersion ?? null;
    const fetched = await fetchSnapshots((o.base ?? DEFAULT_BASE).replace(/\/+$/, ''), o.fetchFn ?? fetch, sectionIdsFor(catalog.sites.length));
    failures = fetched.failures;
    bundle = buildLive(fetched.snapshots, catalog, kp, referenceNow);
  } catch (err) {
    const error = `bundle could not be built: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
    appendLines(file, [{ schema: RECORD_SCHEMA, loggedAt: isoZ(clock().getTime()), siteSetVersion, error }]);
    return { exitCode: 1, written: 1, file };
  }
  const records = pairs.flatMap((pair) => bundle.sites.map((site) => {
    const ev = evaluateSite(bundle, site, AT_SITE, siteOnlyPrefs(site, pair), o.now);
    return toRecord(ev, bundle, pair, { loggedAt: isoZ(clock().getTime()), referenceNow, siteSetVersion, fetchFailures: failures });
  }));
  appendLines(file, records);
  return { exitCode: 0, written: records.length, file };
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { out: { type: 'string' }, base: { type: 'string' }, now: { type: 'string' }, 'due-at': { type: 'string' } } });
  const time = (s: string | undefined, name: string) => {
    const ms = s === undefined ? Date.now() : Date.parse(s);
    if (Number.isNaN(ms)) throw new Error(`--${name} must be an ISO time`);
    return new Date(ms);
  };
  if (!values.out) throw new Error('--out <dir> is required');
  const base = values.base ?? DEFAULT_BASE;
  if (!/^https?:\/\//.test(base)) throw new Error('--base must be an http(s) URL');
  const now = time(values.now, 'now');
  const r = await runLog({ out: values.out, base, now, dueAt: values['due-at'] ? time(values['due-at'], 'due-at') : now });
  console.log(r.file ? `${r.written} line(s) appended to ${r.file}` : 'No (window, lead) pair is due: nothing fetched or written.');
  return r.exitCode;
}

if (process.argv[1]?.endsWith('forecast-log.ts')) {
  main().then((code) => { process.exitCode = code; }, (err: unknown) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 2; });
}
