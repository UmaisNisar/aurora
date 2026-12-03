// The forecast log end to end on the recorded capture served as /v1/snapshot bodies (no network).
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLive, sectionIdsFor, encodeSnapshot, pointsFor, sectionRequests, toRawSnapshot, toSnapshotEntry, type SectionId, type Snapshot } from '../../packages/bundle/src/index.ts';
import { evaluateSite } from '../../packages/core/src/index.ts';
import { RAW, ROOT, loadCatalog } from '../lib/inputs.ts';
import { RawStore } from '../lib/raw-store.ts';
import { duePairs } from './due.mjs';
import { AT_SITE, siteOnlyPrefs, toRecord } from './record.ts';
import { appendLines, runFile, runLog } from './forecast-log.ts';

const store = new RawStore(join(RAW, 'recorded-20261130T0300Z'));
const ref = store.entries.map((e) => e.retrievedAt).sort().at(-1)!;
const catalog = loadCatalog();
/**
 * The phone's inputs for this capture: the seed catalog it was made for (as sites.json, never the live catalog,
 * whose points it does not cover) and the real kp-history.json.
 */
const BUNDLES = mkdtempSync(join(tmpdir(), 'forecast-log-bundles-'));
writeFileSync(join(BUNDLES, 'sites.json'), JSON.stringify({ ...catalog, siteSetVersion: 'test-seed-31' }));
copyFileSync(join(ROOT, 'data/bundles/kp-history.json'), join(BUNDLES, 'kp-history.json'));
const DUE_AT = new Date('2026-11-30T02:00:00Z'); // W2 at 3 h, W1 at 24 h and 48 h
const NOW = new Date(ref);
const KEYS = ['schema', 'loggedAt', 'siteSetVersion', 'referenceNow', 'bundleIssuedAt', 'methodVersion', 'policyVersion', 'siteId', 'windowId', 'windowStart', 'windowEnd',
  'leadTargetH', 'leadActualMin', 'state', 'uncappedState', 'p', 'pLow', 'pHigh', 'pEval', 'evmMinutes', 'confidence', 'caps', 'flags', 'regime', 'window',
  'components', 'provenance', 'slots', 'fetchFailures'].sort();

const snapshot = (section: SectionId): Snapshot => ({
  schema: 1, section, fetchedAt: ref, failures: [],
  entries: sectionRequests(section, ref, pointsFor(catalog.sites)).map((r) => toSnapshotEntry(r.key, store.load(r.key)!)),
});
const bodies = new Map(sectionIdsFor(catalog.sites.length).map((s) => [s, encodeSnapshot(toRawSnapshot(snapshot(s)))]));

/** A fake Worker. `over` replaces a section's answer: a status, 'throw' (network error), or raw bytes. */
function worker(over: Partial<Record<SectionId, number | 'throw' | string>> = {}) {
  const asked: string[] = [];
  const fetchFn = (async (url: string) => {
    asked.push(url);
    const section = url.split('/').at(-1) as SectionId;
    const o = over[section];
    if (o === 'throw') throw new TypeError('fetch failed');
    if (typeof o === 'number') return new Response('{"error":"unavailable"}', { status: o });
    return new Response(typeof o === 'string' ? o : bodies.get(section)!, { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, asked };
}
const tmp = () => mkdtempSync(join(tmpdir(), 'forecast-log-'));
const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
const keysDeep = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysDeep(x, out); }
  return out;
};

describe('runLog', () => {
  it('fetches and writes nothing when no pair is due', async () => {
    const w = worker();
    const out = tmp();
    expect(await runLog({ out, now: new Date('2026-12-01T03:17:00Z'), fetchFn: w.fetchFn })).toEqual({ exitCode: 0, written: 0, file: null });
    expect(w.asked).toEqual([]);
  });

  it('writes one record per site and due pair, only the listed fields and no location', async () => {
    const out = tmp();
    const r = await runLog({ out, now: NOW, dueAt: DUE_AT, fetchFn: worker().fetchFn, base: 'https://example.test/', bundlesDir: BUNDLES });
    const pairs = duePairs(DUE_AT.getTime());
    expect(pairs).toHaveLength(3);
    expect(r).toEqual({ exitCode: 0, written: pairs.length * catalog.sites.length, file: runFile(out, ref) });
    expect(r.file).toBe(join(out, ref.slice(0, 4), ref.slice(5, 7), ref.slice(8, 10), `${ref.slice(11, 19).replaceAll(':', '')}Z.jsonl`)); // one new file per run
    const text = readFileSync(r.file!, 'utf8');
    expect(text).not.toContain('\r');
    const recs = lines(r.file!);
    expect(recs).toHaveLength(r.written);
    for (const rec of recs) {
      expect(Object.keys(rec).sort()).toEqual(KEYS);
      expect(rec.referenceNow).toBe(ref);
      expect([rec.schema, rec.siteSetVersion]).toEqual([2, 'test-seed-31']);
      expect(rec.leadActualMin).toBe(Math.round((Date.parse(rec.windowStart as string) - NOW.getTime()) / 60_000));
      expect(rec.fetchFailures).toEqual([]);
      for (const p of rec.provenance as Record<string, unknown>[]) expect(Object.keys(p).sort()).toEqual(['id', 'issuedAt', 'origin', 'retrievedAt', 'status']);
    }
    const keys = keysDeep(recs);
    for (const k of ['lat', 'lon', 'mlat', 'drive', 'prefs', 'why', 'risks', 'stateReasons', 'originLabel']) expect(keys.has(k)).toBe(false);
    for (const s of catalog.sites) expect(text).not.toMatch(new RegExp(`${s.lat}|${s.lon}`));
    // The engine really ran (a quiet night: p is 0, not missing) and the window's six 30-min slots are kept.
    const w2 = recs.filter((x) => x.windowId === 'W2');
    expect(w2.every((x) => typeof x.p === 'number')).toBe(true);
    expect(w2.every((x) => (x.slots as { time: string }[]).map((s) => s.time.slice(11, 16)).join() === '05:00,05:30,06:00,06:30,07:00,07:30')).toBe(true);
  }, 60_000);

  it('scores the standard window itself: the search starts at the window start, not 25 min later', () => {
    const bundle = buildLive([...bodies.keys()].map(snapshot), catalog, JSON.parse(readFileSync(join(BUNDLES, 'kp-history.json'), 'utf8')), ref);
    const pair = duePairs(DUE_AT.getTime())[0]!;
    const ev = evaluateSite(bundle, bundle.sites[0]!, AT_SITE, siteOnlyPrefs(bundle.sites[0]!, pair), NOW);
    expect(Date.parse(ev.slots.find((s) => s.afterArrival)!.time)).toBe(Date.parse(pair.windowStart));
  }, 60_000);

  it('notes failed or unreadable sections and still logs what the engine says', async () => {
    const out = tmp();
    const r = await runLog({ out, now: NOW, dueAt: DUE_AT, fetchFn: worker({ space: 503, ens: 'throw', clim1: 'not a snapshot', clim2: 404 }).fetchFn, bundlesDir: BUNDLES });
    expect(r.exitCode).toBe(0);
    const recs = lines(r.file!);
    expect(recs).toHaveLength(r.written);
    expect(recs[0]!.fetchFailures).toEqual([
      { section: 'space', reason: 'HTTP 503' }, { section: 'ens', reason: 'network error' }, { section: 'clim1', reason: 'unreadable body' }, { section: 'clim2', reason: 'HTTP 404' },
    ]);
    // No activity data at all: the engine withholds a number rather than the log inventing one.
    expect(recs.every((x) => x.state === 'cant-tell' && x.p === null)).toBe(true);
    // Darkness still comes from the engine's slots, not from kpReq (null throughout a Can't-tell record).
    const w2 = recs.find((x) => x.windowId === 'W2')!.slots as { dark: boolean; kpReq: number | null }[];
    expect(w2.length).toBeGreaterThan(0);
    expect(w2.every((s) => s.dark && s.kpReq === null)).toBe(true);
  }, 60_000);

  it('writes one error line and fails when the bundle cannot be built', async () => {
    const out = tmp();
    const r = await runLog({ out, now: NOW, dueAt: DUE_AT, fetchFn: worker().fetchFn, bundlesDir: join(out, 'missing'), clock: () => new Date('2026-11-30T03:05:00Z') });
    expect(r.exitCode).toBe(1);
    const recs = lines(r.file!);
    expect(recs).toHaveLength(1);
    expect(Object.keys(recs[0]!).sort()).toEqual(['error', 'loggedAt', 'schema', 'siteSetVersion']);
    expect(recs[0]).toMatchObject({ schema: 2, loggedAt: '2026-11-30T03:05:00Z', siteSetVersion: null });
    expect(recs[0]!.error).toMatch(/sites\.json is missing/);
  });
});

describe('the per-slot dark flag', () => {
  it("is the engine's darkness: false for a daytime slot, true for a night slot", () => {
    const bundle = buildLive([...bodies.keys()].map(snapshot), catalog, JSON.parse(readFileSync(join(BUNDLES, 'kp-history.json'), 'utf8')), ref);
    const site = bundle.sites[0]!;
    // A wide window over Toronto's afternoon and evening of 30 Nov (sunset ≈ 21:40 UTC).
    const pair = { windowId: 'W1', windowStart: '2026-11-30T15:00:00Z', windowEnd: '2026-12-01T03:00:00Z', leadH: 6 } as Parameters<typeof toRecord>[2];
    const ev = evaluateSite(bundle, site, AT_SITE, siteOnlyPrefs(site, pair), NOW);
    const slots = toRecord(ev, bundle, pair, { loggedAt: ref, referenceNow: ref, siteSetVersion: null, fetchFailures: [] }).slots;
    const at = (t: string) => slots.find((s) => s.time === t)!;
    expect(at('2026-11-30T18:00:00.000Z').dark).toBe(false); // 13:00 in Toronto
    expect(at('2026-12-01T02:00:00.000Z').dark).toBe(true); // 21:00 in Toronto
    for (const s of slots) expect(s.dark).toBe(ev.slots.find((x) => x.time === s.time)!.dark !== 'not-dark');
  }, 60_000);
});

describe('one file per run', () => {
  it('a second run in the same second writes a new file and leaves the first byte-identical', async () => {
    const out = tmp();
    const a = await runLog({ out, now: NOW, dueAt: DUE_AT, fetchFn: worker().fetchFn, bundlesDir: BUNDLES });
    const first = readFileSync(a.file!);
    const b = await runLog({ out, now: NOW, dueAt: DUE_AT, fetchFn: worker().fetchFn, bundlesDir: BUNDLES });
    expect(b.file).not.toBe(a.file);
    expect(readFileSync(a.file!).equals(first)).toBe(true);
    expect(lines(b.file!)).toHaveLength(b.written);
  });
});

describe('appendLines', () => {
  it('only appends: earlier bytes stay exactly as they were, and a torn last line is closed first', () => {
    const file = join(tmp(), '2026', '12', '01.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    const before = '{"a":1}\n{"b":2}';
    writeFileSync(file, before);
    appendLines(file, [{ c: 3 }, { d: 4 }]);
    appendLines(file, []);
    appendLines(file, [{ e: 5 }]);
    const after = readFileSync(file, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    expect(after).toBe('{"a":1}\n{"b":2}\n{"c":3}\n{"d":4}\n{"e":5}\n');
  });
});
