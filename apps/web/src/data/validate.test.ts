import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FORMAT_MESSAGE, isIsoDate, validateBundle } from './validate.ts';
import { parseIndex } from '../state/source.ts';

// A real recorded bundle from the repo: the validator must accept what the pipeline produces.
const DIR = new URL('../../../../data/bundles/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('index.json', DIR), 'utf8')) as { file: string; mode: string }[];
const recordedFile = index.find((e) => e.mode === 'recorded')?.file ?? '';
const real = JSON.parse(readFileSync(new URL(recordedFile, DIR), 'utf8')) as Record<string, unknown>;
const mutate = (fn: (b: Record<string, unknown> & { provenance: Record<string, unknown>[]; sites: Record<string, unknown>[] }) => void) => {
  const b = structuredClone(real) as Parameters<typeof fn>[0];
  fn(b);
  return validateBundle(b);
};

describe('bundle validation at the trust boundary', () => {
  it('accepts every bundle the pipeline has produced', () => {
    for (const e of index) {
      const check = validateBundle(JSON.parse(readFileSync(new URL(e.file, DIR), 'utf8')));
      expect(check.ok ? 'ok' : `${e.file}: ${check.reason}`).toBe('ok');
    }
  });
  it('rejects unreadable top-level times', () => {
    expect(mutate((b) => { b.referenceNow = 'yesterday'; })).toEqual({ ok: false, message: FORMAT_MESSAGE, reason: 'referenceNow' });
    expect(mutate((b) => { b.slotStart = '2026-13-45T99:00:00Z'; })).toMatchObject({ ok: false, reason: 'slotStart' });
    expect(mutate((b) => { b.blockStart = 1764471600000; })).toMatchObject({ ok: false, reason: 'blockStart' });
  });
  it('checks every provenance timestamp: null is fine, garbage is not', () => {
    expect(mutate((b) => { b.provenance[0]!.issuedAt = null; })).toMatchObject({ ok: true });
    expect(mutate((b) => { b.provenance[0]!.retrievedAt = 'Nov 29'; })).toMatchObject({ ok: false, reason: 'provenance' });
  });
  it('rejects missing arrays the engine needs', () => {
    expect(mutate((b) => { (b as Record<string, unknown>).sites = undefined; })).toMatchObject({ ok: false, reason: 'sites' });
    expect(mutate((b) => { b.sites[0]!.sky = {}; })).toMatchObject({ ok: false, reason: 'sites' });
  });
  it('checks live bundles (built on the device) like any other, but never takes one from the index', () => {
    expect(mutate((b) => { b.mode = 'live'; })).toMatchObject({ ok: true });
    expect(mutate((b) => { b.mode = 'live'; b.referenceNow = 'now'; })).toMatchObject({ ok: false, reason: 'referenceNow' });
    expect(mutate((b) => { b.mode = 'forecast'; })).toMatchObject({ ok: false, reason: 'mode' });
    expect(parseIndex([{ file: 'live.json', mode: 'live', label: 'L', summary: 's', referenceNow: '2026-11-30T03:00:00Z' }])).toEqual([]);
  });
  it('accepts only strict ISO date-times', () => {
    expect(isIsoDate('2026-11-30T03:01:26Z')).toBe(true);
    expect(isIsoDate('2026-11-30T03:01:26.123+00:00')).toBe(true);
    expect(isIsoDate('2026-11-30')).toBe(false);
    expect(isIsoDate('Mon, 30 Nov 2026 03:01:26 GMT')).toBe(false);
  });
  it('matches the pipeline schema on enums, grid lengths and provenance references', () => {
    type Sky = { kind: string; total: unknown[]; provenanceId: string };
    type Site = { access: { status: string; note?: unknown }; sky: { scenarios: Sky[] } };
    const firstSky = (b: { sites: Record<string, unknown>[] }) => (b.sites[0] as unknown as Site).sky.scenarios[0]!;
    expect(mutate((b) => { firstSky(b).kind = 'guess'; })).toMatchObject({ ok: false, reason: 'sites' });
    expect(mutate((b) => { (b.sites[0] as unknown as Site).access.status = 'open-24-7'; })).toMatchObject({ ok: false, reason: 'sites' });
    expect(mutate((b) => { delete (b.sites[0] as unknown as Site).access.note; })).toMatchObject({ ok: false, reason: 'sites' });
    expect(mutate((b) => { firstSky(b).total.pop(); })).toMatchObject({ ok: false, reason: expect.stringMatching(/cloud length$/) });
    expect(mutate((b) => { b.slots = (b.slots as number) + 1; })).toMatchObject({ ok: false, reason: expect.stringMatching(/cloud length$/) });
    expect(mutate((b) => { ((b.activity as { scenarios: { kp3h: unknown[] }[] }).scenarios[0]!).kp3h.push(null); })).toMatchObject({ ok: false, reason: expect.stringMatching(/kp3h length$/) });
    expect(mutate((b) => { firstSky(b).provenanceId = 'nowhere'; })).toMatchObject({ ok: false, reason: 'unknown provenanceId nowhere' });
  });
});
