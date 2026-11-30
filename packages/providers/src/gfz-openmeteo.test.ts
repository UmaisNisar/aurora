import { describe, expect, it } from 'vitest';
import { parseGfzEnsemble, parseGfzIndex, parseGfzTime } from './gfz.ts';
import { backoffMs, fetchRaw } from './http.ts';
import { omForm, parseOpenMeteo, parseOpenMeteoMeta } from './openmeteo.ts';
import { fixture } from './test-helpers.ts';

describe('GFZ ensemble', () => {
  it('extracts ordered members and takes the issue time from Last-Modified', () => {
    const r = parseGfzEnsemble(fixture('gfz-kp-ensemble.json', { headers: { 'last-modified': 'Mon, 30 Nov 2026 01:05:08 GMT' } }), 'kp');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.memberNames).toHaveLength(10);
    expect(r.value.memberNames[9]).toBe('kp_9');
    expect(r.value.times).toEqual(['2026-11-30T00:00:00Z', '2026-11-30T03:00:00Z', '2026-11-30T06:00:00Z']);
    expect(r.value.members.every((m) => m.length === 3)).toBe(true);
    expect(r.provenance.issuedAt).toBe('2026-11-30T01:05:08Z');
  });

  it('ignores a malformed Last-Modified instead of throwing', () => {
    const r = parseGfzEnsemble(fixture('gfz-kp-ensemble.json', { headers: { 'last-modified': 'not a date' } }), 'kp');
    expect(r.ok).toBe(true);
    expect(r.provenance.issuedAt).toBeNull();
    expect(r.provenance.issuedAtBasis).toBeUndefined();
  });

  it('marks a Last-Modified issue time as published-header', () => {
    const r = parseGfzEnsemble(fixture('gfz-kp-ensemble.json', { headers: { 'last-modified': 'Mon, 30 Nov 2026 01:05:08 GMT' } }), 'kp');
    expect(r.provenance.issuedAtBasis).toBe('published-header');
  });

  it('says no issue time when the header is absent, and rejects a missing member set', () => {
    const r = parseGfzEnsemble(fixture('gfz-kp-ensemble.json'), 'kp');
    expect(r.ok && r.provenance.issuedAt).toBeNull();
    expect(parseGfzEnsemble(fixture('gfz-kp-ensemble.json'), 'hp30')).toMatchObject({ ok: false, reason: 'no hp30_N member columns' });
  });

  it('parses dd-mm-yyyy times', () => {
    expect(parseGfzTime('01-12-2026 21:00')).toBe('2026-12-01T21:00:00Z');
    expect(parseGfzTime('2026-12-01 21:00')).toBeNull();
  });
});

describe('GFZ index API', () => {
  it('keeps value, time and status, and the stated licence', () => {
    const r = parseGfzIndex(fixture('gfz-kp-index.json'), 'Kp');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(4);
    expect(r.value[0]).toEqual({ time: '2026-11-29T15:00:00Z', value: 3.333, status: 'pre' });
    expect(r.provenance.licence).toBe('CC BY 4.0');
  });

  it('drops negative fill values and rejects misaligned arrays', () => {
    const body = JSON.stringify({ Kp: [1, -1], datetime: ['2026-01-01T00:00:00Z', '2026-01-01T03:00:00Z'], status: ['def', 'def'] });
    const r = parseGfzIndex(fixture('gfz-kp-index.json', { body }), 'Kp');
    expect(r.ok && r.value).toHaveLength(1);
    const bad = JSON.stringify({ Kp: [1], datetime: ['a', 'b'] });
    expect(parseGfzIndex(fixture('gfz-kp-index.json', { body: bad }), 'Kp').ok).toBe(false);
  });
});

describe('Open-Meteo', () => {
  it('parses a multi-location, multi-model response and keeps nulls', () => {
    const r = parseOpenMeteo(fixture('om-forecast.json'), 'forecast');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(2);
    const loc = r.value[0]!;
    expect(loc.times[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/);
    expect(Object.keys(loc.series)).toContain('cloud_cover_low_gfs_seamless');
    // GEM has no visibility: Open-Meteo returns nulls, and they must stay null.
    expect(loc.series['visibility_gem_seamless']!.every((v) => v === null)).toBe(true);
  });

  it('surfaces the provider reason on an error', () => {
    const r = parseOpenMeteo(fixture('om-error.json', { status: 400 }), 'single-runs');
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('model run is not available') });
  });

  it('rejects a response not requested in GMT', () => {
    const body = JSON.stringify({ latitude: 1, longitude: 2, utc_offset_seconds: -18000, hourly: { time: ['2026-01-01T00:00'], cloud_cover: [1] } });
    expect(parseOpenMeteo(fixture('om-error.json', { body }), 'forecast').ok).toBe(false);
  });

  it('reads run metadata', () => {
    const body = JSON.stringify({ last_run_initialisation_time: 1795975200, last_run_availability_time: 1795997356 });
    const r = parseOpenMeteoMeta(fixture('om-error.json', { body }), 'ecmwf_ifs');
    expect(r.ok && r.value).toEqual({ dataset: 'ecmwf_ifs', initialisedAt: '2026-11-29T18:00:00Z', availableAt: '2026-11-30T00:09:16Z' });
  });

  it('builds a GMT form body for a batch', () => {
    expect(omForm([{ lat: 44.1, lon: -79.2 }, { lat: 45, lon: -80 }], { models: 'era5' })).toEqual({
      latitude: '44.1000,45.0000',
      longitude: '-79.2000,-80.0000',
      timezone: 'GMT',
      models: 'era5',
    });
  });
});

describe('429 back-off', () => {
  it('stops waiting once the total back-off would pass maxWaitMs and returns the 429', async () => {
    let calls = 0;
    const waits: number[] = [];
    const fetchImpl = (async () => { calls++; return new Response('slow down', { status: 429, headers: { 'retry-after': '400' } }); }) as unknown as typeof fetch;
    const r = await fetchRaw('https://example.test/x', { retries: 10, fetchImpl, sleep: async (ms) => { waits.push(ms); } });
    expect(r.status).toBe(429);
    expect(waits).toEqual([400_000]); // a second 400 s wait would pass the 10-minute cap
    expect(calls).toBe(2);
  });

  it('prefers Retry-After, then the rate-limit reset, then a minute', () => {
    expect(backoffMs({ 'retry-after': '5' }, 0)).toBe(5_000);
    expect(backoffMs({ 'x-ratelimit-reset': '1000' }, 0, 990_000)).toBe(11_000);
    expect(backoffMs({}, 1)).toBe(122_000);
  });
});
