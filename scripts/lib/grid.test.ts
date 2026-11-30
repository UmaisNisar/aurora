import { describe, expect, it } from 'vitest';
import { DAY, alignToBlocks, analogShiftMs, hourlyToSlots, isoZ, latestRunBefore, makeGrid, previousDayOffsets, sampleAnalogs, toBlocks } from './grid.ts';

describe('makeGrid', () => {
  it('floors to the slot and block grid and covers every slot with blocks', () => {
    const g = makeGrid('2026-11-30T02:47:13Z', 72);
    expect(isoZ(g.slotStart)).toBe('2026-11-30T02:30:00Z');
    expect(isoZ(g.blockStart)).toBe('2026-11-30T00:00:00Z');
    // 02:30 + 36 h = 14:30 next day; blocks from 00:00 must reach past it → 13 blocks (to 15:00).
    expect(g.blocks).toBe(13);
  });
});

describe('hourlyToSlots', () => {
  it('fills both slots of each hour and leaves missing hours null', () => {
    const times = ['2026-11-30T02:00:00Z', '2026-11-30T03:00:00Z'];
    const out = hourlyToSlots(times, [10, null], Date.parse('2026-11-30T02:30:00Z'), 4);
    expect(out).toEqual([10, null, null, null]);
    expect(hourlyToSlots(times, [10, 20], Date.parse('2026-11-30T02:00:00Z'), 4)).toEqual([10, 10, 20, 20]);
  });

  it('reads an analog year through shiftMs', () => {
    const shift = analogShiftMs(Date.parse('2026-11-30T02:00:00Z'), 2020, -1);
    expect(isoZ(Date.parse('2026-11-30T02:00:00Z') + shift)).toBe('2020-11-29T02:00:00Z');
    const out = hourlyToSlots(['2020-11-29T02:00:00Z'], [55], Date.parse('2026-11-30T02:00:00Z'), 2, shift);
    expect(out).toEqual([55, 55]);
  });
});

describe('toBlocks', () => {
  it('maps block start times and keeps gaps null', () => {
    const m = new Map([[Date.parse('2024-05-10T21:00:00Z'), 8.667], [Date.parse('2024-05-11T03:00:00Z'), 8.333]]);
    expect(toBlocks(m, Date.parse('2024-05-10T21:00:00Z'), 3)).toEqual([8.667, null, 8.333]);
  });
});

describe('run selection (no future information in replays)', () => {
  it('picks the latest 00/12 UTC run at least lag hours old', () => {
    expect(latestRunBefore('2024-05-10T21:00:00Z', 8)).toBe('2024-05-10T12:00');
    expect(latestRunBefore('2024-05-10T19:59:00Z', 8)).toBe('2024-05-10T00:00');
  });

  it('uses previous_day1 only while the run that made it predates referenceNow', () => {
    const ref = '2024-05-10T21:00:00Z';
    const n = previousDayOffsets(ref, Date.parse(ref), 72, 6, 2);
    expect(n[0]).toBe(1); // valid 21:00 → run ~21:00 the day before
    expect(n[36]).toBe(1); // valid 15:00 next day: 15:00 − 24 h + 6 h = 21:00 ≤ ref
    expect(n[38]).toBe(2); // valid 16:00 next day: day1 run would be too late
    expect(n.every((x) => x !== null)).toBe(true);
    expect(previousDayOffsets(ref, Date.parse(ref) + 2 * DAY, 2, 6, 2)).toEqual([null, null]);
  });
});

describe('sampleAnalogs', () => {
  const base = { refMs: Date.parse('2024-05-10T21:00:00Z'), window: 30, n: 60, spanMs: DAY, complete: () => true };

  it('is reproducible, draws without replacement and stays within the day window', () => {
    const years = Array.from({ length: 30 }, (_, i) => 1994 + i);
    const a = sampleAnalogs({ ...base, years, seed: 'x' });
    expect(a).toEqual(sampleAnalogs({ ...base, years, seed: 'x' }));
    expect(a).toHaveLength(60);
    expect(new Set(a.map((x) => `${x.year}/${x.dayOffset}`)).size).toBe(60);
    expect(a.every((x) => Math.abs(x.dayOffset) <= 30)).toBe(true);
  });

  it('never returns the excluded night even when its own year is offered', () => {
    // The reference year is in the list; only the excluded span (the replay night ± 1 day) must be skipped.
    const night: [number, number] = [base.refMs - DAY, base.refMs + 2 * DAY];
    const a = sampleAnalogs({ ...base, years: [2024], n: 100, seed: 'y', excludeMs: [night] });
    expect(a.length).toBeGreaterThan(50); // the rest of 2024's window is still usable
    expect(a.some((x) => { const s = base.refMs + x.shiftMs; return s < night[1] && s + base.spanMs > night[0]; })).toBe(false);
  });

  it('keeps only complete candidates', () => {
    const evenDay = (s: number) => new Date(base.refMs + s).getUTCDate() % 2 === 0;
    const all = sampleAnalogs({ ...base, years: [2022], n: 100, seed: 'y' });
    const b = sampleAnalogs({ ...base, years: [2022], n: 100, seed: 'y', complete: evenDay });
    expect(b.length).toBeGreaterThan(0);
    expect(b.length).toBeLessThan(all.length);
    expect(b.every((x) => evenDay(x.shiftMs))).toBe(true);
  });
});

describe('alignToBlocks (GFZ hourly updates)', () => {
  const pts = (times: string[]) => times.map((time, i) => ({ time, value: i + 1 }));

  it('passes on-grid rows through', () => {
    const r = alignToBlocks(pts(['2026-11-30T00:00:00Z', '2026-11-30T03:00:00Z']));
    expect(r.offsetH).toBe(0);
    expect([...r.byTime.entries()]).toEqual([[Date.parse('2026-11-30T00:00:00Z'), 1], [Date.parse('2026-11-30T03:00:00Z'), 2]]);
  });

  it('moves a 1-h shifted value to the block it starts in, and a 2-h one to the next block', () => {
    const one = alignToBlocks(pts(['2026-11-30T01:00:00Z', '2026-11-30T04:00:00Z']));
    expect(one.offsetH).toBe(1);
    expect([...one.byTime.keys()].map(isoZ)).toEqual(['2026-11-30T00:00:00Z', '2026-11-30T03:00:00Z']);
    const two = alignToBlocks(pts(['2026-11-30T02:00:00Z', '2026-11-30T05:00:00Z']));
    expect(two.offsetH).toBe(2);
    expect([...two.byTime.keys()].map(isoZ)).toEqual(['2026-11-30T03:00:00Z', '2026-11-30T06:00:00Z']);
  });

  it('rejects rows off the whole hour', () => {
    expect(() => alignToBlocks(pts(['2026-11-30T01:30:00Z']))).toThrow(/whole hour/);
  });
});
