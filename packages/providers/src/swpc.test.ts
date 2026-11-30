import { describe, expect, it } from 'vitest';
import { isGeomagneticCode, messagePeriods, parseSwpcAlerts, parseSwpcAlertsArchive, parseSwpcKpForecast, parseSwpcKpObserved, parseSwpcMessage, parseSwpcThreeDay } from './swpc.ts';
import { fixture } from './test-helpers.ts';

describe('SWPC Kp forecast', () => {
  it('parses the list-of-objects format and marks the predicted range', () => {
    const r = parseSwpcKpForecast(fixture('swpc-kp-forecast.json'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value[0]).toEqual({ time: '2026-11-29T18:00:00Z', kp: 1.33, kind: 'observed' });
    expect(r.value.at(-1)).toEqual({ time: '2026-12-03T00:00:00Z', kp: 1.67, kind: 'predicted' });
    expect(r.provenance.validTo).toBe('2026-12-03T00:00:00Z');
    expect(r.provenance.issuedAt).toBeNull();
  });

  it('fails loudly on the legacy header-row array format', () => {
    const r = parseSwpcKpForecast(fixture('swpc-kp-forecast.json', { body: '[["time_tag","kp"],["2026-11-30 00:00:00","1.67"]]' }));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('legacy') });
  });

  it('reports HTTP errors without parsing', () => {
    expect(parseSwpcKpForecast(fixture('swpc-kp-forecast.json', { status: 503 }))).toMatchObject({ ok: false, reason: 'HTTP 503' });
  });

  it('rejects a payload whose fields changed', () => {
    const r = parseSwpcKpForecast(fixture('swpc-kp-forecast.json', { body: '[{"time_tag":"2026-11-30T00:00:00","kp":"1.67"}]' }));
    expect(r.ok).toBe(false);
  });
});

describe('SWPC Kp observed', () => {
  it('parses rows and adds the UTC zone', () => {
    const r = parseSwpcKpObserved(fixture('swpc-kp-observed.json'));
    expect(r.ok && r.value.at(-1)).toEqual({ time: '2026-11-29T21:00:00Z', kp: 1.67, kind: 'observed' });
  });
});

describe('SWPC 3-day forecast text', () => {
  it('reads the issue time and 24 Kp blocks in time order', () => {
    const r = parseSwpcThreeDay(fixture('swpc-3day.txt'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.issuedAt).toBe('2026-11-30T00:30:00Z');
    expect(r.value.kp).toHaveLength(24);
    expect(r.value.kp[0]).toEqual({ time: '2026-11-30T00:00:00Z', kp: 3 });
    expect(r.value.kp.at(-1)).toEqual({ time: '2026-12-02T21:00:00Z', kp: 1.67 });
  });

  it('fails when the Kp breakdown is missing', () => {
    expect(parseSwpcThreeDay(fixture('swpc-3day.txt', { body: ':Issued: 2026 Nov 30 0030 UTC\nnothing here' })).ok).toBe(false);
  });
});

describe('SWPC alerts', () => {
  it('parses live alerts.json messages verbatim with their G level', () => {
    const r = parseSwpcAlerts(fixture('swpc-alerts.json'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const k5 = r.value.find((m) => m.code === 'ALTK05');
    expect(k5).toMatchObject({ issuedAt: '2026-11-28T21:03:00Z', maxG: 1 });
    expect(k5?.text).not.toContain('\r');
  });

  it('parses the monthly HTML archive, including a watch issued before the event', () => {
    const r = parseSwpcAlertsArchive(fixture('swpc-alerts-archive.html'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.map((m) => m.code)).toContain('ALTK08');
    const watch = r.value.find((m) => m.code.startsWith('WATA'));
    expect(watch?.text).toContain('Highest Storm Level Predicted by Day');
    expect(watch?.text).not.toMatch(/<br>|<p>/);
    expect((watch?.issuedAt ?? '9999') < '2024-05-10T21:00:00Z').toBe(true);
  });

  it('reads Valid From/To and leaves maxG null when no G level is stated', () => {
    const m = parseSwpcMessage('Space Weather Message Code: WARK04\r\nIssue Time: 2026 Nov 28 1925 UTC\r\nValid From: 2026 Nov 28 1925 UTC\nValid To: 2026 Nov 29 0300 UTC\n');
    expect(m).toMatchObject({ validFrom: '2026-11-28T19:25:00Z', validTo: '2026-11-29T03:00:00Z', maxG: null });
    expect(parseSwpcMessage('no code here')).toBeNull();
  });

  it('splits the real G4 watch of 9 May 2024 into one UTC-day period per predicted day', () => {
    const { wata99Html } = JSON.parse(fixture('swpc-watch-texts.json').body) as { wata99Html: string };
    const r = parseSwpcAlertsArchive(fixture('swpc-alerts-archive.html', { body: `<hr>${wata99Html}` }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.value[0]!;
    expect(m.days).toEqual([{ day: '2024-05-10', maxG: 1 }, { day: '2024-05-11', maxG: 4 }, { day: '2024-05-12', maxG: 2 }]);
    expect(m.maxG).toBe(4);
    expect(messagePeriods(m)[1]).toEqual({ key: '2024-05-11', validFrom: '2024-05-11T00:00:00Z', validTo: '2024-05-12T00:00:00Z', maxG: 4 });
  });

  it('reads "None (Below G1)" as no storm, not G1', () => {
    const m = parseSwpcMessage('Space Weather Message Code: WATA20\nIssue Time: 2026 Nov 24 1419 UTC\nHighest Storm Level Predicted by Day:\nNov 25:  None (Below G1)   Nov 26:  None (Below G1)   Nov 27:  G1 (Minor)\n')!;
    expect(m.days.map((d) => d.maxG)).toEqual([null, null, 1]);
  });

  it('rolls a December watch into January of the next year', () => {
    const m = parseSwpcMessage('Space Weather Message Code: WATA20\nIssue Time: 2026 Dec 30 1200 UTC\nHighest Storm Level Predicted by Day:\nDec 31:  G1 (Minor)   Jan 01:  G2 (Moderate)\n')!;
    expect(m.days.map((d) => d.day)).toEqual(['2026-12-31', '2027-01-01']);
  });

  it('takes the end of a real extended warning from "Now Valid Until"', () => {
    const { extendedWark04 } = JSON.parse(fixture('swpc-watch-texts.json').body) as { extendedWark04: string };
    const m = parseSwpcMessage(extendedWark04)!;
    expect(messagePeriods(m)).toEqual([{ key: '', validFrom: '2026-11-28T00:56:00Z', validTo: '2026-11-29T12:00:00Z', maxG: null }]);
  });

  it('keeps geomagnetic codes only', () => {
    expect(['WATA50', 'ALTK07', 'WARK05', 'ALTEF3', 'ALTXMF', 'WARPC0'].filter(isGeomagneticCode)).toEqual(['WATA50', 'ALTK07', 'WARK05']);
  });
});
