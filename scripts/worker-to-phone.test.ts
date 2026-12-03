// Worker → phone: the real cron handler (in-memory KV, stubbed provider fetch answering with the recorded
// capture) stores the section snapshots; the phone's path (the Worker's /v1/snapshot route → decodeSnapshot →
// buildLive → evaluate) reads them. One provider
// fails (HTTP 500, timeout, oversize body), first with no earlier snapshot and then with one, and the
// result must say so and never rest on the missing input.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLive, decodeSnapshot, isoZ, pointsFor, readFrame, sectionIdsFor, sectionRequests, type Snapshot } from '../packages/bundle/src/index.ts';
import { evaluate, type Bundle, type EvaluationResult, type TripPrefs } from '../packages/core/src/index.ts';
import { createApp } from '../apps/worker/src/app.ts';
import { MAX_BODY_BYTES } from '../apps/worker/src/fetcher.ts';
import { runScheduled } from '../apps/worker/src/scheduled.ts';
import { FakeKv } from '../apps/worker/src/test-helpers.ts';
import { isoNoMs, type Deps } from '../apps/worker/src/types.ts';
import { compactKpHistory } from './build-bundle.ts';
import { RAW, loadCatalog, loadKpHistory } from './lib/inputs.ts';
import { RawStore } from './lib/raw-store.ts';

const store = new RawStore(join(RAW, readdirSync(RAW).filter((d) => d.startsWith('recorded-')).sort().at(-1)!));
const catalog = loadCatalog();
const kpFile = compactKpHistory(loadKpHistory());
const points = pointsFor(catalog.sites);
const SECTIONS = sectionIdsFor(points.length);
const T0 = Date.parse(store.load('points')!.retrievedAt); // the capture's request time: 03:00:48Z, minute 0
const H = 3_600_000;
const prefs: TripPrefs = {
  origin: { lat: 43.6532, lon: -79.3832 }, originLabel: 'Toronto', maxDriveMin: 360, minState: 'promising', minPct: null, minWindowMin: 45,
  earliestDeparture: null, latestLocalHour: null, timeZone: 'America/Toronto',
};

type Failure = '500' | 'timeout' | 'oversize';
const fail = (f: Failure): Response => {
  if (f === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  return f === '500' ? new Response('upstream error', { status: 500 }) : new Response('{}', { status: 200, headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
};

/**
 * Providers answering every request the Worker builds at `at` with the capture's body. Run times are made
 * current (Open-Meteo run start 3 h before `at`, GFZ Last-Modified 1 h before), so only the injected
 * failure can make anything stale. `failing` answers with `failure` instead. `texts` records each body served,
 * as text, by "key@retrievedAt".
 */
function deps(at: number, failing: string | null, failure: Failure, texts?: Map<string, string>): Deps {
  const byRequest = new Map(SECTIONS.flatMap((s) => sectionRequests(s, isoZ(at), points))
    .map((r) => [`${r.url}\n${r.form ? new URLSearchParams(r.form).toString() : ''}`, r.key]));
  return {
    sectionRequests, points, sections: SECTIONS, now: () => new Date(at), log: () => {},
    fetch: async (url, init) => {
      const key = byRequest.get(`${url}\n${typeof init?.body === 'string' ? init.body : ''}`);
      if (!key) throw new TypeError(`unexpected request ${url}`);
      if (key === failing) return fail(failure);
      const raw = store.load(key)!;
      const headers = { ...raw.headers };
      if (headers['last-modified'] && key.startsWith('gfz')) headers['last-modified'] = new Date(at - H).toUTCString();
      const body = key.startsWith('om-meta-') ? raw.body.replace(/"last_run_initialisation_time":\d+/, `"last_run_initialisation_time":${Math.floor((at - 3 * H) / H) * 3600}`) : raw.body;
      texts?.set(`${key}@${isoNoMs(new Date(at))}`, body);
      return new Response(body, { status: raw.status, headers });
    },
  };
}

async function cron(kv: FakeKv, at: number, failing: string | null = null, failure: Failure = '500') {
  await runScheduled(kv, deps(at, failing, failure), new Date(at));
}
/** A first fill: sky at its :05 slot 55 min before T0, then space at T0 (minute 0). Bootstraps never ride on space ticks. */
async function skyThenSpace(kv: FakeKv, failing: string | null = null, failure: Failure = '500') {
  await cron(kv, T0 - 55 * 60_000, failing, failure);
  await cron(kv, T0, failing, failure);
}
/** What the phone receives: each section from the Worker's own /v1/snapshot route, decoded as the phone decodes it. */
async function served(kv: FakeKv, at: number): Promise<Snapshot[]> {
  const app = createApp(deps(at, null, '500'));
  const out: Snapshot[] = [];
  for (const s of SECTIONS) {
    const res = await app.request(`/v1/snapshot/${s}`, {}, { AURORA_KV: kv });
    if (res.status === 404) continue;
    expect(res.status, s).toBe(200);
    const snap = decodeSnapshot(new Uint8Array(await res.arrayBuffer()), s);
    expect(snap, s).not.toBeNull();
    out.push(snap!);
  }
  return out;
}
async function phone(kv: FakeKv, at: number): Promise<{ snaps: Snapshot[]; disclosure: string[]; r: EvaluationResult; b: Bundle }> {
  const snaps = await served(kv, at);
  const b = buildLive(snaps, catalog, kpFile, isoZ(at + 60_000), { seedId: 'chain' });
  return { snaps, disclosure: b.disclosure, r: evaluate(b, prefs, new Date(at + 60_000)), b };
}
const usedBy = (r: EvaluationResult, id: string) => r.ranked.filter((e) => e.why.some((w) => w.provenanceIds.includes(id))).length;
const REASON: Record<Failure, string> = { '500': 'HTTP 500', timeout: 'timeout', oversize: 'body over size cap' };

describe('no earlier snapshot (first run)', () => {
  it('everything answering: each section arrives at its own slot or an idle slot, each missing input disclosed until then', async () => {
    const kv = new FakeKv();
    const missing = async (at: number) => (await phone(kv, at)).disclosure.filter((d) => /^(Missing|Dropped|The latest fetch)/.test(d));
    const era5 = (years: number[]) => years.map((y) => `Missing: ERA5 sky climatology for ${y} (not fetched).`);
    const ens = ['Missing: ECMWF ensemble cloud (not fetched).', 'Missing: ecmwf_ifs025_ensemble run metadata (not fetched).'];
    await cron(kv, T0); // 03:00: space only
    // 03:05 sky, 03:07 clim1 (its own slot), 03:15 idle: clim2 (clim first), 03:25 ens (its own slot), 03:35 idle: clim3
    const expected: [number, string[]][] = [[5, [...ens, ...era5([2023, 2024, 2025])]], [7, [...ens, ...era5([2024, 2025])]], [15, [...ens, ...era5([2025])]], [25, era5([2025])], [35, []]];
    for (const [min, want] of expected) {
      const at = T0 + min * 60_000;
      await cron(kv, at);
      expect(await missing(at), `minute ${min}`).toEqual(want);
    }
    const T1 = T0 + 35 * 60_000;
    const { disclosure, r } = await phone(kv, T1);
    expect(disclosure.filter((d) => /^(Missing|Dropped|The latest fetch)/.test(d))).toEqual([]);
    expect(usedBy(r, 'gfz-kp-ensemble')).toBe(r.ranked.length);
    expect(r.ranked.every((e) => e.state !== 'cant-tell' && e.p !== null)).toBe(true);
  });

  it.each(['500', 'timeout', 'oversize'] as Failure[])('GFZ ensemble fails (%s): disclosed with the reason, SWPC alone, capped and Low', async (f) => {
    const kv = new FakeKv();
    await skyThenSpace(kv, 'gfz-kp-ensemble', f);
    const { snaps, disclosure, r } = await phone(kv, T0);
    expect(snaps.find((s) => s.section === 'space')!.failures).toEqual([{ key: 'gfz-kp-ensemble', reason: REASON[f], at: isoZ(T0) }]);
    expect(disclosure).toContain(`Missing: GFZ Kp ensemble (latest fetch failed: ${REASON[f]} at ${isoZ(T0)}).`);
    expect(usedBy(r, 'gfz-kp-ensemble')).toBe(0);
    for (const e of r.ranked) {
      expect(e.flags, e.siteId).toContain('gfz-missing');
      expect(e.confidence.level, e.siteId).toBe('low');
      expect(['not-worth', 'developing'], e.siteId).toContain(e.state);
    }
  });

  it('the GEM/GFS forecast times out: no cloud forecast, so Can\'t tell everywhere with no number', async () => {
    const kv = new FakeKv();
    await skyThenSpace(kv, 'om-forecast', 'timeout');
    const { disclosure, r } = await phone(kv, T0);
    expect(disclosure).toContain(`Missing: GEM/GFS cloud forecast (latest fetch failed: timeout at ${isoZ(T0 - 55 * 60_000)}).`);
    for (const e of r.ranked) expect(`${e.siteId} ${e.state} ${e.p} ${e.pEval} ${e.window}`).toBe(`${e.siteId} cant-tell null null null`);
  });
});

describe('with an earlier snapshot', () => {
  it('the kept GFZ copy is used while fresh, and dropped (capped, Low) once past its 12-h limit', async () => {
    const kv = new FakeKv();
    await skyThenSpace(kv);
    for (const [hours, usable] of [[1, true], [13, false]] as const) {
      const at = T0 + hours * H + 10 * 60_000; // minute 10: the sky section refreshes too
      await cron(kv, at, 'gfz-kp-ensemble', '500');
      const { snaps, disclosure, r } = await phone(kv, at);
      const kept = snaps.find((s) => s.section === 'space')!.entries.find((e) => e.key === 'gfz-kp-ensemble')!;
      expect(kept.retrievedAt).toBe(isoZ(T0));
      expect(disclosure).toContain(`The latest fetch of gfz-kp-ensemble failed (HTTP 500 at ${isoZ(at)}); the older response retrieved at ${isoZ(T0)} is used.`);
      const gfz = r.ranked.map((e) => e.freshness.find((x) => x.provenanceId === 'gfz-kp-ensemble')!.status);
      expect(new Set(gfz)).toEqual(new Set([usable ? 'fresh' : 'stale']));
      expect(usedBy(r, 'gfz-kp-ensemble')).toBe(usable ? r.ranked.length : 0);
      expect(r.ranked.every((e) => e.flags.includes('gfz-missing'))).toBe(!usable);
    }
  });

  it('every section failing for 4 h: the kept copies age the bundle past its 3-h limit and the phone shows Can\'t tell', async () => {
    const kv = new FakeKv();
    await skyThenSpace(kv);
    const at = T0 + 4 * H + 10 * 60_000;
    await runScheduled(kv, { ...deps(at, null, '500'), fetch: async () => fail('500') }, new Date(at));
    const { r } = await phone(kv, at);
    expect(r.appState).toBe('stale');
    for (const e of r.ranked) expect(`${e.state} ${e.p} ${e.flags.includes('stale-bundle')}`).toBe('cant-tell null true');
  });
});

describe('the framed format against the legacy JSON format', () => {
  it('a bundle built from the framed snapshots deep-equals one built from the legacy JSON of the same capture', async () => {
    const kv = new FakeKv();
    const texts = new Map<string, string>();
    const T1 = T0 + 45 * 60_000;
    for (let at = T0; at <= T1; at += 60_000) await runScheduled(kv, deps(at, null, '500', texts), new Date(at)); // every minute: own slots, then idle slots
    // The same entries as the old Worker stored them: JSON, bodies as the text the providers sent.
    const legacyKv = new FakeKv();
    for (const s of SECTIONS) {
      const f = readFrame(kv.bytes(`snap:${s}`)!, s)!;
      const entries = f.entries.map(({ body: _bytes, ...m }) => ({ ...m, body: texts.get(`${m.key}@${m.retrievedAt}`)! }));
      expect(entries.every((e) => typeof e.body === 'string')).toBe(true);
      const legacy: Snapshot = { schema: 1, section: s, fetchedAt: f.fetchedAt, entries, failures: f.failures };
      await legacyKv.put(`snap:${s}`, JSON.stringify(legacy), { metadata: kv.data.get(`snap:${s}`)!.metadata });
    }
    const framed = await phone(kv, T1);
    const legacy = await phone(legacyKv, T1);
    expect(legacyKv.bytes('snap:sky')![0]).toBe('{'.charCodeAt(0));
    expect(framed.snaps.map((x) => x.section)).toEqual(['space', 'sky', 'ens', 'clim1', 'clim2', 'clim3']);
    expect(framed.snaps).toEqual(legacy.snaps);
    expect(framed.b).toEqual(legacy.b);
  });
});
