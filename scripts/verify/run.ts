// The nightly verification report (methodology §12.2–§12.3): reads every run file of the forecast log, loads truth
// (cache under truth/, fetching only what is missing), matches, and writes reports/YYYY-MM-DD/{verification.json,
// index.html}. Runs on GitHub Actions (.github/workflows/verify.yml) or locally; see scripts/verify/README.md.
// Usage: npx tsx scripts/verify/run.ts --log <forecast-log checkout> --out <dir> [--now <iso>]
//   --out  where new truth files and the report are written (the workflow passes the log checkout itself)
//   --now  the report date and the "complete day" cut-off (default: the real time)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { M0 } from '../../packages/core/src/index.ts';
import { buildReport, matchRecords, renderReportHtml, type VerificationReport } from '../../packages/verification/src/index.ts';
import { ROOT } from '../lib/inputs.ts';
import { dayOf, fetchKpDays, fetchSkyDays, loadTruth, truthRows, writeNew, type Coords } from './truth.ts';

const DAY = 86_400_000;

/** Every `*.jsonl` run file of the log (not truth/, reports/ or dot folders), in path order, one entry per line. */
export function readLog(dir: string): unknown[] {
  const files: string[] = [];
  const walk = (d: string, top: boolean) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory() && !e.name.startsWith('.') && !(top && (e.name === 'truth' || e.name === 'reports'))) walk(join(d, e.name), false);
      else if (e.isFile() && e.name.endsWith('.jsonl')) files.push(join(d, e.name));
    }
  };
  walk(dir, true);
  return files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) as unknown; } catch { return 'unparseable'; } }));
}

/** Site id → coordinates, from the live catalog and the seed list (ids are stable forever; see the knowledge base). */
export function loadCoords(root = ROOT): Map<string, { lat: number; lon: number }> {
  const m = new Map<string, { lat: number; lon: number }>();
  for (const f of ['data/sites/forecast-sites.json', 'data/sites/seed-sites.json']) {
    for (const s of (JSON.parse(readFileSync(join(root, f), 'utf8')) as { sites: { id: string; lat: number; lon: number }[] }).sites) {
      if (!m.has(s.id)) m.set(s.id, { lat: s.lat, lon: s.lon });
    }
  }
  return m;
}

/** UTC days (complete by `nowMs`) whose truth the scorable records need, with the sites each day needs. */
function truthNeeds(lines: readonly unknown[], nowMs: number): Map<string, Set<string>> {
  const need = new Map<string, Set<string>>();
  for (const l of lines) {
    const r = l as { siteId?: unknown; state?: unknown; components?: unknown; slots?: { time?: unknown }[] } | null;
    if (!r || typeof r !== 'object' || typeof r.siteId !== 'string' || r.state === 'cant-tell' || !r.components || !Array.isArray(r.slots)) continue;
    for (const s of r.slots) {
      if (typeof s?.time !== 'string' || !Number.isFinite(Date.parse(s.time))) continue;
      const day = dayOf(s.time);
      if (Date.parse(day) + DAY > nowMs) continue;
      need.set(day, (need.get(day) ?? new Set()).add(r.siteId));
    }
  }
  return need;
}

export const TRUTH_NOTES = [
  'Activity truth: GFZ Kp (kp.gfz.de, CC BY 4.0) per 3-h UTC block. Status "def" is definitive; any other status ("pre", "now") is provisional and scored only in the provisional stream.',
  `Sky truth: ERA5 hourly low, mid and high cloud (Open-Meteo historical archive, models=era5, the grid cell nearest the site). Clear = the engine's own effective cloud max(low, mid, ${M0.highCloudFactor}·high) ≤ ${M0.clearCeffMax}%, as in its isClear. A 30-min slot uses the hour it starts in.`,
  `ERA5 has no visibility: the visibility part of the engine's "clear" (visibility ≥ ${M0.minVisibilityM} m) is not verified.`,
  'Darkness: schema-2 records use the engine\'s per-slot dark flag; schema-1 records infer it from kpReq (set only in dark slots).',
];

export interface VerifyOptions { log: string; out: string; now: Date; fetchFn?: typeof fetch; coords?: Coords }
export interface VerifyResult {
  report: VerificationReport; reportDir: string | null; written: string[];
  calls: { gfzRequests: number; omRequests: number; omWeightedCalls: number }; failures: string[];
}

export async function runVerify(o: VerifyOptions): Promise<VerifyResult> {
  const nowMs = o.now.getTime();
  const stamp = o.now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
  const coords = o.coords ?? loadCoords();
  const lines = readLog(o.log);
  const need = truthNeeds(lines, nowMs);
  const cache = loadTruth([o.log, o.out]);
  const written: string[] = [];
  const save = (rel: string, data: unknown) => { writeNew(join(o.out, rel), data); written.push(rel); };

  // Activity: every needed day without a definitive file. A provisional file is written once and later superseded by a
  // definitive one (a new file; the provisional one stays).
  const kp = await fetchKpDays([...need.keys()].filter((d) => !cache.kp.get(d)?.definitive).sort(), o.fetchFn);
  for (const f of kp.files) {
    const have = cache.kp.get(f.day);
    if (f.status === 'provisional' && have?.provisional) continue;
    save(`truth/kp/${f.day}.${f.status}.json`, f);
    cache.kp.set(f.day, { ...have, [f.status]: f });
  }

  // Sky: per day, the needed sites (with coordinates) no cached file holds yet.
  const skyNeed = new Map<string, Set<string>>();
  for (const [day, ids] of need) {
    const have = new Set(cache.sky.filter((f) => f.day === day).flatMap((f) => Object.keys(f.sites)));
    const missing = [...ids].filter((id) => coords.has(id) && !have.has(id));
    if (missing.length) skyNeed.set(day, new Set(missing));
  }
  const sky = await fetchSkyDays(skyNeed, coords, o.fetchFn);
  for (const f of sky.files) { save(`truth/sky/${f.day}.${stamp}.json`, f); cache.sky.push(f); }

  const failures = [...kp.failures, ...sky.failures];
  const noCoords = [...new Set([...need.values()].flatMap((s) => [...s]))].filter((id) => !coords.has(id)).sort();
  const notes = [
    ...TRUTH_NOTES,
    ...failures.map((f) => `Truth fetch failed this run, cached truth used: ${f}`),
    ...(noCoords.length ? [`No coordinates for ${noCoords.join(', ')}: no sky truth for them.`] : []),
    ...(cache.unreadable.length ? [`Unreadable truth files ignored: ${cache.unreadable.join(', ')}`] : []),
  ];
  const report = buildReport(matchRecords(lines, truthRows(cache)), { generatedAt: o.now.toISOString().replace(/\.\d+Z$/, 'Z'), notes });

  let reportDir: string | null = `reports/${o.now.toISOString().slice(0, 10)}`;
  if (existsSync(join(o.out, reportDir)) || existsSync(join(o.log, reportDir))) reportDir = null; // add-only: one report a day
  else {
    save(`${reportDir}/verification.json`, report);
    save(`${reportDir}/index.html`, renderReportHtml(report));
  }
  return { report, reportDir, written, calls: { gfzRequests: kp.requests, omRequests: sky.requests, omWeightedCalls: sky.weightedCalls }, failures };
}

/** The headline: what the log holds and how much of it has matured, per component and lead bin. */
export function headline(r: VerifyResult): string[] {
  const k = r.report.counts;
  const out = [
    `log lines ${k.lines}: ${k.errorLines} error, ${k.malformed} malformed, ${k.duplicates} duplicate, ${k.cantTell} Can't tell, ${k.nullComponents} without components, ${k.outsideLeadBins} outside the lead bins`,
    `immature (truth does not cover the window yet): activity ${k.activity.immature}, sky ${k.sky.immature}; sky darkness unknown ${k.sky.darknessUnknown}`,
  ];
  for (const c of r.report.cells) if (c.stream === 'definitive' || c.n > 0) out.push(`${c.component.padEnd(8)} ${c.leadBin.padEnd(6)} ${c.stream.padEnd(11)} n=${c.n} nights=${c.nights}${c.scores?.bss != null ? ` BSS=${c.scores.bss.toFixed(3)}` : ''}`);
  out.push(`truth requests: GFZ ${r.calls.gfzRequests}, Open-Meteo ${r.calls.omRequests} (${r.calls.omWeightedCalls} weighted calls); new files ${r.written.length}${r.reportDir ? '' : '; a report for this date already exists, none written'}`);
  for (const f of r.failures) out.push(`warning: ${f}`);
  return out;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { log: { type: 'string' }, out: { type: 'string' }, now: { type: 'string' } } });
  if (!values.log || !values.out) throw new Error('--log <forecast-log checkout> and --out <dir> are required');
  const now = values.now === undefined ? new Date() : new Date(Date.parse(values.now));
  if (Number.isNaN(now.getTime())) throw new Error('--now must be an ISO time');
  const r = await runVerify({ log: values.log, out: values.out, now });
  for (const l of headline(r)) console.log(l);
  return 0;
}

if (process.argv[1]?.endsWith('run.ts')) {
  main().then((code) => { process.exitCode = code; }, (err: unknown) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 2; });
}
