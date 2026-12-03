// The forecast log's due-pair rule (methodology §12.1): standard windows in Toronto local time, across DST.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { duePairs } from './due.mjs';

const at = (iso: string) => duePairs(Date.parse(iso)).map((p) => `${p.windowId} ${p.windowStart}–${p.windowEnd.slice(11, 16)} L${p.leadH}`);

describe('duePairs', () => {
  it('picks the pairs whose target time is within 30 min, in winter (EST)', () => {
    expect(at('2026-12-01T01:17:00Z')).toEqual(['W1 2026-12-01T02:00:00Z–05:00 L1']);
    expect(at('2026-12-01T02:17:00Z')).toEqual([
      'W2 2026-12-01T05:00:00Z–08:00 L3', 'W1 2026-12-02T02:00:00Z–05:00 L24', 'W1 2026-12-03T02:00:00Z–05:00 L48',
    ]);
    expect(at('2026-12-01T03:17:00Z')).toEqual([]);
  });

  it('includes exactly 30 min either side and nothing beyond', () => {
    expect(at('2026-12-01T00:30:00Z')).toEqual(['W1 2026-12-01T02:00:00Z–05:00 L1']);
    expect(at('2026-12-01T00:29:00Z')).toEqual([]);
    expect(at('2026-11-30T23:30:00Z')).toEqual(['W1 2026-12-01T02:00:00Z–05:00 L3', 'W2 2026-12-01T05:00:00Z–08:00 L6']);
    expect(at('2026-11-30T23:31:00Z')).toEqual([]);
  });

  it('rolls over local midnight: W2 belongs to the night before, leads reach the third night', () => {
    // 23:17 EST on 30 Nov: tonight's W2 starts at 00:00 local on 1 Dec.
    expect(at('2026-12-01T04:17:00Z')).toEqual(['W2 2026-12-01T05:00:00Z–08:00 L1']);
    // 00:17 EST on 1 Dec: the night of 1 Dec (24 h) and of 2 Dec (48 h).
    expect(at('2026-12-01T05:17:00Z')).toEqual(['W2 2026-12-02T05:00:00Z–08:00 L24', 'W2 2026-12-03T05:00:00Z–08:00 L48']);
  });

  it('follows the March DST change: W1 moves an hour earlier in UTC and W2 lasts 2 h that night', () => {
    expect(at('2027-03-14T01:00:00Z')).toEqual([
      'W1 2027-03-14T02:00:00Z–05:00 L1', 'W1 2027-03-15T01:00:00Z–04:00 L24', 'W1 2027-03-16T01:00:00Z–04:00 L48',
    ]);
    expect(at('2027-03-14T04:00:00Z')).toEqual([
      'W2 2027-03-14T05:00:00Z–07:00 L1', 'W2 2027-03-15T04:00:00Z–07:00 L24', 'W2 2027-03-16T04:00:00Z–07:00 L48',
    ]);
  });

  it('follows the November DST change: W1 moves an hour later in UTC and W2 lasts 4 h the night 01:00 repeats', () => {
    expect(at('2026-11-01T00:00:00Z')).toEqual(['W1 2026-11-01T01:00:00Z–04:00 L1']);
    expect(at('2026-11-01T03:00:00Z')).toEqual(['W2 2026-11-01T04:00:00Z–08:00 L1']);
    expect(at('2026-11-01T02:00:00Z')).toEqual(['W1 2026-11-02T02:00:00Z–05:00 L24', 'W1 2026-11-03T02:00:00Z–05:00 L48']);
  });

  it('the workflow cron (:47, 13 min early) catches every pair of a whole year, on time or up to 43 min late', () => {
    const yml = readFileSync(join(import.meta.dirname, '../../.github/workflows/forecast-log.yml'), 'utf8');
    const m = /cron: '47 ([\d,-]+) \* \* \*'/.exec(yml);
    expect(m, 'cron line').not.toBeNull();
    const hours = new Set(m![1]!.split(',').flatMap((part) => {
      const [a, b] = part.split('-').map(Number);
      return Array.from({ length: (b ?? a!) - a! + 1 }, (_, k) => a! + k);
    }));
    const key = (p: { windowStart: string; leadH: number }) => `${p.windowStart} ${p.leadH}`;
    const used = new Set<number>();
    const HOUR = 3_600_000;
    // 2026-2027 covers both DST changes in each year. Every pair's target time is a whole UTC hour.
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2028, 0, 1); t += HOUR) {
      const target = duePairs(t).filter((p) => Date.parse(p.windowStart) - p.leadH * HOUR === t).map(key);
      if (target.length === 0) continue;
      const runHour = new Date(t - HOUR).getUTCHours();
      expect(hours.has(runHour), `no run at ${runHour}:47 UTC for ${new Date(t).toISOString()}`).toBe(true);
      used.add(runHour);
      for (const lateMin of [0, 43]) {
        const got = new Set(duePairs(t - 13 * 60_000 + lateMin * 60_000).map(key));
        for (const k of target) expect(got.has(k), `${k} missed by a run ${lateMin} min late`).toBe(true);
      }
    }
    expect([...hours].filter((h) => !used.has(h)), 'scheduled hours that are never due').toEqual([]);
  }, 60_000); // a whole year minute by minute: ~5 s alone, slower under the full suite

  it('works as the workflow gate: due=/at= in $GITHUB_OUTPUT, exit 0 either way', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'due-')), 'gh-output');
    const run = (now: string) => execFileSync(process.execPath, [join(import.meta.dirname, 'due.mjs'), '--now', now], { env: { ...process.env, GITHUB_OUTPUT: out } });
    run('2026-12-01T01:17:00Z');
    run('2026-12-01T03:17:00Z');
    expect(readFileSync(out, 'utf8')).toBe('due=true\nat=2026-12-01T01:17:00Z\ndue=false\nat=2026-12-01T03:17:00Z\n');
  });
});
