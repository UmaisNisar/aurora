import { M0, evaluateSite, straightLineDrive } from '@aurora/core';
import { describe, expect, it } from 'vitest';
import { NOW, bundle, prefs, site } from '../../core/src/engine/testBundle.ts';
import { leadBinOf, matchRecords, nightKey, type CloudTruth, type KpTruth, type LogRecordInput } from './match.ts';

describe('the engine invariant darkness is read from', () => {
  it('sets kpReq exactly in the slots that are not "not-dark", for a site the model can reach', () => {
    const p = prefs();
    const s = site();
    const ev = evaluateSite(bundle(), s, straightLineDrive(p.origin, s), p, new Date(NOW));
    expect(ev.state).not.toBe('cant-tell');
    expect(ev.flags).not.toContain('not-reachable-by-model');
    expect(new Set(ev.slots.map((x) => x.dark === 'not-dark'))).toEqual(new Set([true, false])); // both kinds present
    for (const x of ev.slots) expect([x.time, x.kpReq !== null]).toEqual([x.time, x.dark !== 'not-dark']);
  });
});

// W1 on the evening of 2026-12-03 (EST): 21:00–00:00 local = 02:00–05:00 UTC, six 30-min slots.
// Kp blocks: 00Z covers the 02:00 and 02:30 slots, 03Z covers 03:00–04:30. Cloud hours: 02, 03, 04 UTC.
const START = '2026-12-04T02:00:00.000Z';
const slotTimes = Array.from({ length: 6 }, (_, i) => new Date(Date.parse(START) + i * 1_800_000).toISOString());

function rec(o: Partial<LogRecordInput> & { kpReq?: (number | null)[] } = {}): LogRecordInput {
  const { kpReq = [null, null, 4, 4, 4, 4], ...rest } = o;
  return {
    schema: 1, loggedAt: '2026-12-03T20:00:00.000Z', siteId: 'site-a', windowStart: START, windowEnd: '2026-12-04T05:00:00.000Z',
    leadTargetH: 6, state: 'possible', flags: [], components: { activityReachShare: 0.4, skyClearShare: 0.7 },
    slots: slotTimes.map((time, i) => ({ time, kpReq: kpReq[i]! })), ...rest,
  };
}
const kp = (b00: number, b03: number, provisional = false): KpTruth[] => [
  { blockStart: '2026-12-04T00:00:00Z', kp: b00, provisional }, { blockStart: '2026-12-04T03:00:00Z', kp: b03, provisional },
];
const cloud = (h02: number, h03: number, h04: number, siteId = 'site-a'): CloudTruth[] =>
  [h02, h03, h04].map((c, i) => ({ siteId, time: `2026-12-04T0${2 + i}:00:00Z`, totalCloudPct: c, provisional: false }));
const run = (records: unknown[], k: KpTruth[], c: CloudTruth[]) => matchRecords(records, { kp: k, cloud: c });

describe('component outcomes', () => {
  it('activity: observed Kp reaching kpReq (at equality) in a dark slot is an event', () => {
    const { pairs } = run([rec()], kp(1, 4), cloud(100, 100, 100));
    expect(pairs.find((x) => x.component === 'activity')).toMatchObject({ p: 0.4, o: 1, provisional: false, leadBin: '0-6h', night: '2026-12-03' });
    expect(run([rec()], kp(1, 3.67), cloud(100, 100, 100)).pairs.find((x) => x.component === 'activity')!.o).toBe(0);
  });

  it('sky: truth cloud at the engine clear threshold in a dark slot is an event; just above is not', () => {
    const at = run([rec()], kp(0, 0), cloud(100, M0.clearCeffMax, 100)).pairs.find((x) => x.component === 'sky');
    expect(at).toMatchObject({ p: 0.7, o: 1 });
    expect(run([rec()], kp(0, 0), cloud(100, M0.clearCeffMax + 1, 100)).pairs.find((x) => x.component === 'sky')!.o).toBe(0);
  });

  it('ignores slots that are not dark (kpReq null) for both components', () => {
    // Hour 02 (the two non-dark slots) is clear and their Kp block is 9; the dark slots see Kp 1 and full cloud.
    const { pairs } = run([rec()], kp(9, 1), cloud(0, 100, 100));
    expect(pairs.map((x) => [x.component, x.o])).toEqual([['activity', 0], ['sky', 0]]);
  });

  it('scores activity but not sky when the site is not reachable by the model (darkness unknown)', () => {
    const { pairs, counts } = run([rec({ kpReq: [null, null, null, null, null, null], flags: ['not-reachable-by-model'] })], kp(9, 9), cloud(0, 0, 0));
    expect(pairs).toEqual([expect.objectContaining({ component: 'activity', o: 0 })]);
    expect(counts.sky.darknessUnknown).toBe(1);
  });
});

describe('maturity, provisional truth, dedupe and exclusions', () => {
  it('counts a record as immature until truth covers every slot of its window', () => {
    const { pairs, counts } = run([rec()], kp(5, 5).slice(0, 1), cloud(0, 0, 0).slice(0, 2));
    expect(pairs).toEqual([]);
    expect(counts.activity).toEqual({ scored: 0, provisional: 0, immature: 1 });
    expect(counts.sky).toMatchObject({ scored: 0, immature: 1 });
  });

  it('marks pairs scored with provisional truth, and prefers definitive truth when both exist', () => {
    const prov = run([rec()], [...kp(5, 5).slice(0, 1), { blockStart: '2026-12-04T03:00:00Z', kp: 5, provisional: true }], cloud(0, 0, 0));
    expect(prov.pairs.find((x) => x.component === 'activity')!.provisional).toBe(true);
    expect(prov.counts.activity).toEqual({ scored: 0, provisional: 1, immature: 0 });
    const both = run([rec()], [...kp(1, 1, true), ...kp(5, 5)], cloud(0, 0, 0));
    expect(both.pairs.find((x) => x.component === 'activity')).toMatchObject({ provisional: false, o: 1 });
  });

  it('keeps the earliest loggedAt of duplicate (siteId, windowStart, leadTargetH)', () => {
    const later = rec({ loggedAt: '2026-12-03T20:40:00.000Z', components: { activityReachShare: 0.9, skyClearShare: 0.9 } });
    const { pairs, counts } = run([later, rec(), rec({ leadTargetH: 12 })], kp(5, 5), cloud(0, 0, 0));
    expect(counts.duplicates).toBe(1);
    expect(pairs.filter((x) => x.leadTargetH === 6).map((x) => x.p)).toEqual([0.4, 0.7]);
    expect(pairs.filter((x) => x.leadTargetH === 12)).toHaveLength(2);
  });

  it('counts and excludes Can\'t tell, null components, error lines and malformed lines; accepts schema 2', () => {
    const lines: unknown[] = [
      rec({ state: 'cant-tell', components: null }),
      rec({ components: null, siteId: 'b' }),
      rec({ components: { activityReachShare: null, skyClearShare: 0.5 }, siteId: 'c' }),
      { schema: 1, loggedAt: '2026-12-03T20:00:00Z', error: 'bundle failed' },
      { ...rec({ siteId: 'd' }), schema: 3 }, 'not json', null,
      { ...rec({ siteId: 'f' }), schema: 2, siteSetVersion: 'sites-v2' },
      rec({ siteId: 'e', leadTargetH: 96 }),
    ];
    const { pairs, counts } = run(lines, kp(5, 5), [...cloud(0, 0, 0), ...cloud(0, 0, 0, 'f')]);
    expect(counts).toMatchObject({ lines: 9, cantTell: 1, nullComponents: 2, errorLines: 1, malformed: 3, outsideLeadBins: 1, duplicates: 0 });
    expect(pairs.map((x) => [x.siteId, x.component])).toEqual([['f', 'activity'], ['f', 'sky']]);
  });

  it('ignores unusable truth values and counts them', () => {
    const { counts } = run([rec()], [...kp(5, 5), { blockStart: 'x', kp: 3, provisional: false }, { blockStart: '2026-12-05T00:00:00Z', kp: 11, provisional: false }], cloud(0, 0, -5));
    expect(counts.badTruth).toBe(3);
    expect(counts.sky.immature).toBe(1);
  });
});

describe('lead bins and nights', () => {
  it('bins leads with the upper bound inclusive', () => {
    expect([0, 1, 6, 6.5, 12, 24, 48, 72, 73, -1].map(leadBinOf)).toEqual(['0-6h', '0-6h', '0-6h', '6-24h', '6-24h', '6-24h', '24-72h', '24-72h', null, null]);
  });

  it('puts both windows of one evening on one night, in winter and summer time', () => {
    expect(nightKey('2026-12-04T02:00:00Z')).toBe('2026-12-03'); // W1 21:00 EST
    expect(nightKey('2026-12-04T05:00:00Z')).toBe('2026-12-03'); // W2 00:00 EST
    expect(nightKey('2026-07-04T01:00:00Z')).toBe('2026-07-03'); // W1 21:00 EDT
    expect(nightKey('2026-07-04T04:00:00Z')).toBe('2026-07-03'); // W2 00:00 EDT
  });
});
