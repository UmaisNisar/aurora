// Truth fetchers, the runner end to end and the add-only guard, on fake GFZ / Open-Meteo answers (no network).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runFile } from '../log/forecast-log.ts';
import { headline, runVerify } from './run.ts';
import { OM_MAX_CHUNKS, fetchKpDays, fetchSkyDays, type KpDayFile, type SkyDayFile } from './truth.ts';

const HOUR = 3_600_000;
const tmp = () => mkdtempSync(join(tmpdir(), 'verify-'));
const COORDS = new Map([['on-0001', { lat: 44.3349, lon: -79.3245 }], ['on-0002', { lat: 45.5, lon: -78.25 }]]);

/**
 * Fake providers. GFZ: Kp from `kp(blockStart)`, status from `status(day)`. Open-Meteo archive: per location and hour,
 * `[low, mid, high]` or null (ERA5 not there yet). Every request is recorded.
 */
function providers(o: { kp?: (t: string) => number; status?: (day: string) => string; cloud?: (lat: number, t: string) => [number, number, number] | null; gfzStatus?: number; omCost?: number } = {}) {
  const asked: { url: string; body: URLSearchParams | null }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? new URLSearchParams(init.body) : null;
    asked.push({ url, body });
    if (url.startsWith('https://kp.gfz.de/')) {
      if (o.gfzStatus) return new Response('down', { status: o.gfzStatus });
      const q = new URL(url).searchParams;
      const datetime: string[] = [];
      for (let t = Date.parse(q.get('start')!); t <= Date.parse(q.get('end')!); t += 3 * HOUR) datetime.push(new Date(t).toISOString().replace('.000Z', 'Z'));
      return Response.json({ Kp: datetime.map((t) => (o.kp ?? (() => 2))(t)), datetime, status: datetime.map((t) => (o.status ?? (() => 'def'))(t.slice(0, 10))), meta: { license: 'CC BY 4.0' } });
    }
    const lats = body!.get('latitude')!.split(',').map(Number);
    const times: string[] = [];
    for (let t = Date.parse(body!.get('start_date')!); t < Date.parse(body!.get('end_date')!) + 24 * HOUR; t += HOUR) times.push(new Date(t).toISOString().slice(0, 16));
    const locs = lats.map((lat) => {
      const v = times.map((t) => (o.cloud ?? (() => [0, 0, 0]))(lat, `${t}:00Z`));
      return { latitude: lat, longitude: -79, utc_offset_seconds: 0, hourly: { time: times, ...Object.fromEntries(['low', 'mid', 'high'].map((k, j) => [`cloud_cover_${k}`, v.map((x) => x?.[j] ?? null)])) } };
    });
    return Response.json(locs, { headers: o.omCost ? { 'x-ratelimit-cost': String(o.omCost) } : {} });
  }) as unknown as typeof fetch;
  return { fetchImpl, asked };
}

describe('fetchKpDays (GFZ)', () => {
  it('returns complete UTC days only, definitive when every block is "def", in one request', async () => {
    const p = providers({ status: (d) => (d === '2026-12-03' ? 'def' : 'pre') });
    const r = await fetchKpDays(['2026-12-03', '2026-12-04'], p.fetchImpl);
    expect(p.asked.map((a) => a.url)).toEqual(['https://kp.gfz.de/app/json/?start=2026-12-03T00:00:00Z&end=2026-12-04T21:00:00Z&index=Kp']);
    expect(r.files.map((f) => [f.day, f.status, f.values.length])).toEqual([['2026-12-03', 'definitive', 8], ['2026-12-04', 'provisional', 8]]);
    expect(r.files[0]!.values[1]).toEqual({ blockStart: '2026-12-03T03:00:00Z', kp: 2, status: 'def' });
  });

  it('leaves out a day that is missing a block, and reports an HTTP failure without files', async () => {
    const p = providers();
    const short = (async (url: string) => {
      const res = await p.fetchImpl(url);
      const j = (await res.json()) as { Kp: number[]; datetime: string[]; status: string[] };
      return Response.json({ ...j, Kp: j.Kp.slice(0, -1), datetime: j.datetime.slice(0, -1), status: j.status.slice(0, -1) });
    }) as unknown as typeof fetch;
    expect((await fetchKpDays(['2026-12-03'], short)).files).toEqual([]);
    const down = await fetchKpDays(['2026-12-03'], providers({ gfzStatus: 503 }).fetchImpl);
    expect(down).toMatchObject({ files: [], requests: 1, failures: [expect.stringMatching(/^GFZ Kp: HTTP 503/)] });
  });
});

describe('fetchSkyDays (Open-Meteo ERA5)', () => {
  it('asks for the three layers from ERA5, one location per site, and writes only complete site-days', async () => {
    // ERA5 ends at 2026-12-04 12:00 for every site: 12-03 is complete, 12-04 is "no truth yet".
    const p = providers({ cloud: (lat, t) => (t >= '2026-12-04T12' ? null : [lat > 45 ? 90 : 10, 5, 40]), omCost: 2 });
    const need = new Map([['2026-12-03', new Set(['on-0001', 'on-0002', 'on-9999'])], ['2026-12-04', new Set(['on-0002'])]]);
    const r = await fetchSkyDays(need, COORDS, p.fetchImpl);
    expect(p.asked).toHaveLength(1);
    const form = Object.fromEntries(p.asked[0]!.body!);
    expect(form).toMatchObject({ latitude: '44.3349,45.5000', longitude: '-79.3245,-78.2500', hourly: 'cloud_cover_low,cloud_cover_mid,cloud_cover_high', start_date: '2026-12-03', end_date: '2026-12-04', models: 'era5', timezone: 'GMT' });
    expect(r.weightedCalls).toBe(2);
    expect(r.files.map((f) => [f.day, Object.keys(f.sites)])).toEqual([['2026-12-03', ['on-0001', 'on-0002']]]);
    expect(r.files[0]!.sites['on-0001']).toMatchObject({ lat: 44.3349, low: Array(24).fill(10), mid: Array(24).fill(5), high: Array(24).fill(40) });
  });

  it('splits days into ≤ 14-day chunks and fetches at most OM_MAX_CHUNKS of them per run, oldest first', async () => {
    const p = providers();
    const days = ['2026-10-01', '2026-10-14', '2026-10-15', '2026-11-20', '2026-12-01'];
    await fetchSkyDays(new Map(days.map((d) => [d, new Set(['on-0001'])])), COORDS, p.fetchImpl);
    expect(OM_MAX_CHUNKS).toBe(2);
    expect(p.asked.map((a) => `${a.body!.get('start_date')}..${a.body!.get('end_date')}`)).toEqual(['2026-10-01..2026-10-14', '2026-10-15..2026-10-15']);
  });
});

// ─── The runner end to end ───────────────────────────────────────────────────────────────────────────────────────

const slots = (start: string, kpReq: (number | null)[], dark?: boolean[]) =>
  kpReq.map((k, i) => ({ time: new Date(Date.parse(start) + i * 1_800_000).toISOString(), kpReq: k, ...(dark ? { dark: dark[i] } : {}) }));
const record = (o: Record<string, unknown>) => ({
  schema: 1, loggedAt: '2026-12-03T04:21:24Z', siteId: 'on-0001', windowId: 'W2', windowStart: '2026-12-03T05:00:00Z', windowEnd: '2026-12-03T08:00:00Z',
  leadTargetH: 1, state: 'not-worth', flags: [], components: { activityReachShare: 0.2, skyClearShare: 0.5 }, slots: slots('2026-12-03T05:00:00Z', Array(6).fill(5)), ...o,
});

/** A small forecast-log checkout: schema-1 and schema-2 records, a duplicate, Can't tell, an unknown site, an error line and junk. */
function fixtureLog(): string {
  const dir = tmp();
  const a = record({});
  const b = record({ schema: 2, siteSetVersion: 'sites-v2', siteId: 'on-0002', windowId: 'W1', windowStart: '2026-12-04T02:00:00Z', windowEnd: '2026-12-04T05:00:00Z', leadTargetH: 6,
    components: { activityReachShare: 0.4, skyClearShare: 0.7 }, slots: slots('2026-12-04T02:00:00Z', [null, null, 4, 4, 4, 4], [false, false, true, true, true, true]) });
  const lines = [a, { ...a, loggedAt: '2026-12-03T04:50:00Z' }, record({ siteId: 'on-9999' }), { schema: 1, loggedAt: '2026-12-03T05:21:00Z', error: 'bundle could not be built' }];
  mkdirSync(join(dir, '2026/12/03'), { recursive: true });
  writeFileSync(join(dir, '2026/12/03/042123Z.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n{"torn\n');
  mkdirSync(join(dir, '2026/12/04'), { recursive: true });
  const cantTell = record({ schema: 2, siteSetVersion: 'sites-v2', windowStart: '2026-12-06T05:00:00Z', windowEnd: '2026-12-06T08:00:00Z', leadTargetH: 48, state: 'cant-tell', components: null,
    slots: slots('2026-12-06T05:00:00Z', Array(6).fill(null), Array(6).fill(true)) });
  writeFileSync(join(dir, '2026/12/04/001700Z.jsonl'), [b, cantTell].map((l) => JSON.stringify(l)).join('\n') + '\n');
  return dir;
}
const cell = (r: Awaited<ReturnType<typeof runVerify>>, stream: string, component: string, leadBin = '0-6h') =>
  r.report.cells.find((c) => c.stream === stream && c.component === component && c.leadBin === leadBin)!.n;
const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;

describe('runVerify', () => {
  it('fetches missing truth, caches it as new files, matches and writes the dated report; later runs fetch only what is missing', async () => {
    const log = fixtureLog();
    // Night 1: 12-03 Kp definitive (5 everywhere: reaches kpReq 5), 12-04 still "pre"; ERA5 complete through 12-03 only.
    // on-0001 is clear (ceff = max(10, 5, 0.5·40) = 20 ≤ 30).
    const p1 = providers({ kp: () => 5, status: (d) => (d === '2026-12-03' ? 'def' : 'pre'), cloud: (_, t) => (t >= '2026-12-04' ? null : [10, 5, 40]) });
    const r1 = await runVerify({ log, out: log, now: new Date('2026-12-10T10:23:00Z'), fetchFn: p1.fetchImpl, coords: COORDS });
    expect(r1.written).toEqual(['truth/kp/2026-12-03.definitive.json', 'truth/kp/2026-12-04.provisional.json', 'truth/sky/2026-12-03.20261210T102300Z.json',
      'reports/2026-12-10/verification.json', 'reports/2026-12-10/index.html']);
    expect(r1.report.counts).toMatchObject({ lines: 7, errorLines: 1, malformed: 1, duplicates: 1, cantTell: 1, activity: { scored: 2, provisional: 1, immature: 0 }, sky: { scored: 1, provisional: 0, immature: 2 } });
    expect([cell(r1, 'definitive', 'activity'), cell(r1, 'provisional', 'activity'), cell(r1, 'definitive', 'sky')]).toEqual([2, 1, 1]);
    expect(r1.calls).toEqual({ gfzRequests: 1, omRequests: 1, omWeightedCalls: 2 }); // on-9999 has no coordinates: not asked for
    expect(r1.report.notes.join(' ')).toMatch(/visibility part of the engine's "clear" \(visibility ≥ 1000 m\) is not verified/);
    expect(r1.report.notes).toContain('No coordinates for on-9999: no sky truth for them.');
    expect(json(join(log, r1.reportDir!, 'verification.json'))).toEqual(JSON.parse(JSON.stringify(r1.report)));
    expect(readFileSync(join(log, r1.reportDir!, 'index.html'), 'utf8')).toMatch(/^<!doctype html>.*not verified/s);
    expect(headline(r1)[0]).toBe("log lines 7: 1 error, 1 malformed, 1 duplicate, 1 Can't tell, 0 without components, 0 outside the lead bins");

    // Later that day: 12-04 is still provisional and not in ERA5. Asked again, but nothing new is written.
    const r1b = await runVerify({ log, out: log, now: new Date('2026-12-10T18:00:00Z'), fetchFn: p1.fetchImpl, coords: COORDS });
    expect([r1b.written, r1b.reportDir, r1b.calls.gfzRequests, r1b.calls.omRequests]).toEqual([[], null, 1, 1]);

    // Night 2: 12-04 is now definitive and in ERA5. Only 12-04 is asked for; the provisional file stays as it was.
    const provBefore = readFileSync(join(log, 'truth/kp/2026-12-04.provisional.json'), 'utf8');
    const p2 = providers({ kp: () => 5, cloud: () => [80, 0, 0] });
    const r2 = await runVerify({ log, out: log, now: new Date('2026-12-11T10:23:00Z'), fetchFn: p2.fetchImpl, coords: COORDS });
    expect(p2.asked.map((a) => a.url.startsWith('https://kp.gfz.de/') ? new URL(a.url).searchParams.get('start') : `${a.body!.get('start_date')} ${a.body!.get('latitude')}`))
      .toEqual(['2026-12-04T00:00:00Z', '2026-12-04 45.5000']);
    expect(r2.written).toEqual(['truth/kp/2026-12-04.definitive.json', 'truth/sky/2026-12-04.20261211T102300Z.json', 'reports/2026-12-11/verification.json', 'reports/2026-12-11/index.html']);
    expect(readFileSync(join(log, 'truth/kp/2026-12-04.provisional.json'), 'utf8')).toBe(provBefore);
    expect(json<KpDayFile>(join(log, 'truth/kp/2026-12-04.definitive.json')).status).toBe('definitive');
    expect(r2.report.counts).toMatchObject({ activity: { scored: 3, provisional: 0 }, sky: { scored: 2, immature: 1 } });
    expect(json<SkyDayFile>(join(log, 'truth/sky/2026-12-04.20261211T102300Z.json')).sites['on-0002']!.low[2]).toBe(80);

    // Everything cached: no request at all, and the same inputs give byte-identical reports in two places.
    const p3 = providers({ gfzStatus: 500 });
    const [o3, o4] = [tmp(), tmp()];
    const r3 = await runVerify({ log, out: o3, now: new Date('2026-12-12T10:23:00Z'), fetchFn: p3.fetchImpl, coords: COORDS });
    await runVerify({ log, out: o4, now: new Date('2026-12-12T10:23:00Z'), fetchFn: p3.fetchImpl, coords: COORDS });
    expect(p3.asked).toEqual([]);
    expect(r3.written).toEqual(['reports/2026-12-12/verification.json', 'reports/2026-12-12/index.html']);
    for (const f of ['verification.json', 'index.html']) expect(readFileSync(join(o3, 'reports/2026-12-12', f), 'utf8')).toBe(readFileSync(join(o4, 'reports/2026-12-12', f), 'utf8'));
  });

  it('never replaces a report of the same date, and states a failed truth fetch in the report', async () => {
    const log = fixtureLog();
    const r1 = await runVerify({ log, out: log, now: new Date('2026-12-10T10:23:00Z'), fetchFn: providers({ gfzStatus: 503, cloud: () => null }).fetchImpl, coords: COORDS });
    expect(r1.report.notes).toContain('Truth fetch failed this run, cached truth used: GFZ Kp: HTTP 503');
    expect(r1.report.counts.activity).toEqual({ scored: 0, provisional: 0, immature: 3 });
    const before = readFileSync(join(log, 'reports/2026-12-10/verification.json'), 'utf8');
    const r2 = await runVerify({ log, out: log, now: new Date('2026-12-10T18:00:00Z'), fetchFn: providers().fetchImpl, coords: COORDS });
    expect(r2.reportDir).toBeNull();
    expect(r2.written.some((f) => f.startsWith('reports/'))).toBe(false);
    expect(readFileSync(join(log, 'reports/2026-12-10/verification.json'), 'utf8')).toBe(before);
    expect(existsSync(join(log, 'truth/kp/2026-12-03.definitive.json'))).toBe(true);
  });
});

// ─── The add-only guard and the workflows ────────────────────────────────────────────────────────────────────────

describe('add-only guard', () => {
  const guard = join(import.meta.dirname, 'add-only-guard.mjs');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8' });
  const node = (cwd: string, ...args: string[]) => { try { execFileSync(process.execPath, [guard, ...args], { cwd, encoding: 'utf8' }); return 'ok'; } catch (e) { return (e as { stdout: string }).stdout; } };
  const check = (cwd: string) => { git(cwd, 'add', '-A'); return node(cwd); };

  it('passes new files and refuses an edit, a delete or a rename', () => {
    const repo = tmp();
    git(repo, 'init', '-q');
    mkdirSync(join(repo, 'truth/kp'), { recursive: true });
    writeFileSync(join(repo, 'truth/kp/a.json'), '1');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'first');
    writeFileSync(join(repo, 'truth/kp/b.json'), '2');
    expect(check(repo)).toBe('ok');
    git(repo, 'commit', '-qm', 'second');
    writeFileSync(join(repo, 'truth/kp/a.json'), '3');
    expect(check(repo)).toMatch(/Refusing to publish.*\nM\ttruth\/kp\/a\.json/s);
    git(repo, 'checkout', '--', '.');
    git(repo, 'reset', '-q');
    git(repo, 'mv', 'truth/kp/b.json', 'truth/kp/c.json');
    expect(check(repo)).toMatch(/D\ttruth\/kp\/b\.json/);
  });

  it('incoming: accepts only allowed paths, and no dot file or folder anywhere in the artifact', () => {
    const RUN_FILE = String.raw`^\d{4}/\d{2}/\d{2}/\d{6}Z(-\d+)?\.jsonl$`;
    const dir = tmp();
    const put = (rel: string) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), '{}\n'); };
    put('2026/12/03/042123Z.jsonl');
    put('2026/12/03/042123Z-77.jsonl');
    expect(node(dir, 'incoming', dir, RUN_FILE)).toBe('ok');
    put('.git/config');
    put('2026/12/03/notes.txt');
    put('2026/.hooks/x.jsonl');
    const out = node(dir, 'incoming', dir, RUN_FILE);
    expect(out).toMatch(/^::error::Refusing to publish/);
    expect(out.split('\n').slice(1).filter(Boolean).sort()).toEqual(['not allowed\t.git', 'not allowed\t2026/.hooks', 'unexpected path\t2026/12/03/notes.txt']);
  });
});

describe('the two workflows that push to forecast-log', () => {
  const yml = (name: string) => readFileSync(join(import.meta.dirname, `../../.github/workflows/${name}.yml`), 'utf8');
  /** The text before `jobs:` and each job's block (comment lines dropped), keyed by job id. */
  const parts = (name: string) => {
    const [top, rest] = yml(name).replace(/^\s*#.*\n/gm, '').split(/^jobs:\n/m);
    const jobs = Object.fromEntries(rest!.split(/^(?= {2}[\w-]+:\n)/m).map((b) => [/^ {2}([\w-]+):/.exec(b)![1]!, b]));
    return { top: top!, jobs };
  };
  const steps = (job: string) => job.split(/^ {6}- /m).slice(1);
  const hours = (spec: string) => new Set(spec.split(',').flatMap((part) => {
    const [a, b] = part.split('-').map(Number);
    return Array.from({ length: (b ?? a!) - a! + 1 }, (_, k) => a! + k);
  }));

  it("the logger's publish never treats a failed checkout as a missing branch: only an API 404 starts the orphan branch, with its remote", () => {
    const pub = parts('forecast-log').jobs['publish']!;
    expect(pub).not.toMatch(/continue-on-error/);
    const probe = steps(pub).find((s) => s.includes('/branches/forecast-log'))!;
    expect(probe).toMatch(/404\) echo "exists=false"/);
    expect(probe).toMatch(/\*\) echo "::error::[^"]*"; exit 1/);
    const orphan = steps(pub).find((s) => s.includes('--orphan'))!;
    expect(orphan).toMatch(/if: steps\.exists\.outputs\.exists == 'false'/);
    expect(orphan).toMatch(/remote add origin "\$GITHUB_SERVER_URL\/\$GITHUB_REPOSITORY"/);
  });

  it('share one workflow-level concurrency group, and verify runs in an hour the logger never uses, nor the hour around it', () => {
    for (const name of ['verify', 'forecast-log']) {
      const { top, jobs } = parts(name);
      expect(top).toMatch(/^concurrency:\n {2}group: forecast-log\n {2}cancel-in-progress: false$/m);
      expect(Object.values(jobs).join('')).not.toMatch(/concurrency:/);
    }
    const logHours = hours(/cron: '47 ([\d,-]+) \* \* \*'/.exec(yml('forecast-log'))![1]!);
    const [, min, hour] = /cron: '(\d+) (\d+) \* \* \*'/.exec(yml('verify'))!.map(Number);
    expect(min).not.toBe(0);
    for (const h of [hour! - 1, hour!, hour! + 1]) expect(logHours.has((h + 24) % 24), `logger runs at ${h}:47`).toBe(false);
  });

  it.each(['verify', 'forecast-log'])('%s: the build job runs the code with a read-only token and no token in any env', (name) => {
    const { top, jobs } = parts(name);
    expect(Object.keys(jobs)).toEqual(['build', 'publish']);
    expect(top).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(jobs.build).toMatch(/^ {4}permissions:\n {6}contents: read\n/m);
    expect(jobs.build).not.toMatch(/contents: write|secrets\.|github\.token|GH_TOKEN|GITHUB_TOKEN/);
    expect(jobs.build).toMatch(/npm ci/);
  });

  it.each(['verify', 'forecast-log'])('%s: the publish job never runs npm or the default branch\'s code, and pushes with hooks off', (name) => {
    const { jobs } = parts(name);
    const pub = jobs.publish!;
    expect(pub).toMatch(/^ {4}needs: build\n/m);
    expect(pub).toMatch(/^ {4}permissions:\n {6}contents: write\n/m);
    expect(pub).not.toMatch(/\bnpm\b|\bnpx\b|\btsx\b|setup-node/);
    const checkouts = steps(pub).filter((s) => s.startsWith('uses: actions/checkout'));
    expect(checkouts.length).toBe(1);
    for (const c of checkouts) expect(c).toMatch(/\n {10}ref: forecast-log\n/);
    expect(pub).toMatch(/contents\/scripts\/verify\/add-only-guard\.mjs\?ref=\$GITHUB_SHA/);
    expect(pub.indexOf('guard.mjs" incoming')).toBeGreaterThan(-1);
    expect(pub.indexOf('guard.mjs" incoming')).toBeLessThan(pub.indexOf('cp -R'));
    expect(pub).toMatch(/G="git -c core\.hooksPath=\/dev\/null -c core\.fsmonitor=false"\n.*\n.*\n\s+\$G -c "http\.\$GITHUB_SERVER_URL\/\.extraheader=AUTHORIZATION: basic \$B64" push/);
  });

  it('the publish allow-lists accept exactly what the logger and the runner write', () => {
    const allow = (name: string) => new RegExp(/guard\.mjs" incoming "\$RUNNER_TEMP\/new" '([^']+)'/.exec(parts(name).jobs.publish!)![1]!);
    const logged = runFile('', '2026-12-03T04:21:23Z').replaceAll('\\', '/').replace(/^\//, '');
    expect([logged, logged.replace('.jsonl', '-4242.jsonl')].map((f) => allow('forecast-log').test(f))).toEqual([true, true]);
    const verified = ['truth/kp/2026-12-03.definitive.json', 'truth/kp/2026-12-04.provisional.json', 'truth/sky/2026-12-03.20261210T102300Z.json',
      'reports/2026-12-10/verification.json', 'reports/2026-12-10/index.html'];
    expect(verified.map((f) => allow('verify').test(f))).toEqual(verified.map(() => true));
    expect(['truth/kp/x.json', 'reports/2026-12-10/a.js', '2026/12/03/042123Z.jsonl'].some((f) => allow('verify').test(f))).toBe(false);
    expect(allow('forecast-log').test('truth/kp/2026-12-03.definitive.json')).toBe(false);
  });

  it('use the Node-24 majors of checkout and setup-node, and no checkout keeps credentials', () => {
    for (const name of ['verify', 'forecast-log']) {
      const s = yml(name);
      for (const u of s.match(/uses: actions\/(checkout|setup-node)@\S+/g)!) expect(u).toMatch(/@v5$/);
      const { jobs } = parts(name);
      for (const st of Object.values(jobs).flatMap(steps).filter((x) => x.startsWith('uses: actions/checkout'))) expect(st).toMatch(/persist-credentials: false/);
    }
  });
});
