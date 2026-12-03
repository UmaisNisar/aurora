import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeyValueStore } from '../lib/storage.ts';
import { routeHref } from '../lib/maps.ts';
import { ApiError, kpWords, parseAlerts, registerDevice, serverInfo, ServerFullError, uploadReports, withDevice, DEFAULT_ALERTS, type AlertSettings } from '../alerts/alerts.ts';
import { answersOf, loadOutcomes, migrateV1, nightOf, saveOutcome, toUpload, type OutcomeReport } from './outcomes.ts';
import { ovationNear } from './ovation.ts';
import { departedAt, positionAt, weatherAt, type Leg } from './trip.ts';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}
const blocked: KeyValueStore = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceededError'); } };

const report = (over: Partial<OutcomeReport> = {}): OutcomeReport => ({
  id: 't1|site', tripId: 't1', siteId: 'on-0003', bundleId: 'live-x', mode: 'live', at: '2026-11-30T05:00:00.000Z', night: '2026-11-29',
  eye: 'yes', camera: 'not-tried', sky: 'partly', asked: 'site', methodVersion: 'm1', stateShown: 'promising', pShown: 0.4, uploaded: false, ...over,
});

describe('outcome reports (§12.1)', () => {
  it('the night is the local date the evening began: 1 AM in Toronto belongs to the day before', () => {
    expect(nightOf('2026-11-30T06:00:00Z', 'America/Toronto')).toBe('2026-11-29');
    expect(nightOf('2026-11-30T02:00:00Z', 'America/Toronto')).toBe('2026-11-29');
  });
  it('a second answer at the same point replaces the first; other reports are kept', () => {
    const s = memoryStore();
    saveOutcome(report(), s);
    saveOutcome(report({ id: 't1|next-open', asked: 'next-open' }), s);
    saveOutcome(report({ eye: 'no' }), s);
    expect(loadOutcomes(s).map((r) => [r.id, r.eye])).toEqual([['t1|next-open', 'yes'], ['t1|site', 'no']]);
  });
  it('migrates every Phase 1 report without losing one, keeps the v1 key, and migrates only once', () => {
    const s = memoryStore();
    const v1 = [
      { siteId: 'on-0005', bundleId: 'replay-2024-05-10', mode: 'replay', outcome: 'naked-eye', at: '2024-05-11T03:00:00.000Z' },
      { siteId: 'on-0005', bundleId: 'b', mode: 'live', outcome: 'camera-only', at: '2026-11-30T05:00:00.000Z' },
      { siteId: 'on-0005', bundleId: 'b', mode: 'live', outcome: 'nothing', at: '2026-11-30T05:00:00.000Z' },
      { siteId: 'on-0005', bundleId: 'b', mode: 'recorded', outcome: 'clouded-out', at: '2026-11-30T05:00:00.000Z' },
      { siteId: 'x', outcome: 'aliens' },
    ];
    s.setItem('aurora.outcomes.v1', JSON.stringify(v1));
    const got = loadOutcomes(s);
    expect(got.map((r) => [r.legacyOutcome, r.eye, r.camera, r.sky, r.asked, r.night])).toEqual([
      ['naked-eye', 'yes', null, null, 'legacy', '2024-05-10'],
      ['camera-only', 'no', 'yes', null, 'legacy', '2026-11-29'],
      ['nothing', 'no', null, null, 'legacy', '2026-11-29'],
      ['clouded-out', 'no', null, 'clouded', 'legacy', '2026-11-29'],
    ]);
    expect(s.data.get('aurora.outcomes.v1')).toBe(JSON.stringify(v1));
    saveOutcome(report(), s);
    expect(loadOutcomes(s)).toHaveLength(5); // v2 exists now: v1 is not migrated again
    expect(migrateV1('nope', 'America/Toronto')).toEqual([]);
  });
  it('stores no location: only the site id, the night and the answers', () => {
    const s = memoryStore();
    saveOutcome(report(), s);
    const keys = Object.keys((JSON.parse(s.data.get('aurora.outcomes.v2')!) as object[])[0]!);
    expect(keys.some((k) => /lat|lon|origin|position/i.test(k))).toBe(false);
  });
  it('drops tampered entries, and never throws when storage is blocked', () => {
    const s = memoryStore();
    s.setItem('aurora.outcomes.v2', JSON.stringify([report(), { ...report(), eye: 'maybe' }, 'x']));
    expect(loadOutcomes(s)).toEqual([report()]);
    expect(saveOutcome(report(), blocked)).toBe(false);
    expect(loadOutcomes(blocked)).toEqual([]);
    expect(answersOf(report({ camera: null }))).toEqual({ eye: 'yes', camera: undefined, sky: 'partly' });
  });
  it('uploads at most one complete live report per trip, never replays, legacy or partial ones', () => {
    const rs = [
      report(), report({ id: 't1|next-open', asked: 'next-open' }), report({ id: 't2|site', tripId: 't2', mode: 'replay' }),
      report({ id: 'legacy-0', tripId: null, asked: 'legacy' }), report({ id: 't3|site', tripId: 't3', sky: null }),
      report({ id: 't4|site', tripId: 't4', uploaded: true }), report({ id: 't4|next-open', tripId: 't4', asked: 'next-open' }),
    ];
    expect(toUpload(rs).map((r) => r.id)).toEqual(['t1|site']);
  });
});

describe('sharing reports (opt-in)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const device = { id: 'dev_abcdef12', secret: 's'.repeat(43) };
  const sharing = { ...DEFAULT_ALERTS, device, shareReports: true };
  const noSave = () => undefined;
  const fresh = { id: 'dev_fresh0001', secret: 't'.repeat(43) };
  it('sends nothing while sharing is off or without device credentials; when on, posts to the device route with its secret', async () => {
    const s = memoryStore();
    saveOutcome(report(), s);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await uploadReports({ ...sharing, shareReports: false }, noSave, s)).toBe(0);
    expect(await uploadReports({ ...sharing, device: null }, noSave, s)).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await uploadReports(sharing, noSave, s)).toBe(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/v1/devices/dev_abcdef12/outcomes');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${'s'.repeat(43)}`);
    expect(JSON.parse(String(init.body))).toEqual({ siteId: 'on-0003', night: '2026-11-29', eye: true, camera: 'not-tried', sky: 'partly', methodVersion: 'm1', stateShown: 'promising', pShown: 0.4, expedition: true });
    expect(loadOutcomes(s)[0]!.uploaded).toBe(true);
    expect(await uploadReports(sharing, noSave, s)).toBe(0);
  });
  it('a 400 marks that report rejected and moves on; a 429 or a network error stops and retries later', async () => {
    const s = memoryStore();
    for (const t of ['t1', 't2', 't3']) saveOutcome(report({ id: `${t}|site`, tripId: t }), s);
    const answers = [400, 204, 429];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: answers.shift()! })));
    expect(await uploadReports(sharing, noSave, s)).toBe(1);
    expect(loadOutcomes(s).map((r) => [r.id, r.uploaded, r.rejected ?? false])).toEqual([['t1|site', false, true], ['t2|site', true, false], ['t3|site', false, false]]);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await uploadReports(sharing, noSave, s)).toBe(0);
    const later = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', later);
    expect(await uploadReports(sharing, noSave, s)).toBe(1); // t3 only: the rejected t1 is never sent again, but kept
    expect(later).toHaveBeenCalledTimes(1);
    expect(loadOutcomes(s)).toHaveLength(3);
  });
  it('registration: the code goes as a Bearer token, only when given; a refused code is a 403, a full server its own error', async () => {
    const authOf = (init?: RequestInit) => (init?.headers as Record<string, string> | undefined)?.Authorization;
    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => (authOf(init) === 'Bearer wrong' ? new Response(null, { status: 403 }) : Response.json({ deviceId: 'dev_abcdef12', deviceSecret: 's'.repeat(43) }, { status: 201 })));
    vi.stubGlobal('fetch', fetchMock);
    expect(await registerDevice()).toEqual(device);
    expect(authOf((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1])).toBeUndefined();
    await expect(registerDevice('wrong')).rejects.toMatchObject({ status: 403 });
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    await expect(registerDevice()).rejects.toBeInstanceOf(ServerFullError);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ key: `B${'A'.repeat(86)}`, registrationCode: true })));
    expect(await serverInfo()).toEqual({ key: `B${'A'.repeat(86)}`, codeRequired: true });
  });
  it('an evicted device (401 or 404) is registered again with the saved code, saved, and the call retried once', async () => {
    const s = memoryStore();
    saveOutcome(report(), s);
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      seen.push(`${init?.method} ${u} ${(init?.headers as Record<string, string>).Authorization ?? ''}`);
      if (u === '/v1/devices') return Response.json({ deviceId: fresh.id, deviceSecret: fresh.secret }, { status: 201 });
      return new Response(null, { status: u.includes(device.id) ? 404 : 204 });
    }));
    const saved: AlertSettings[] = [];
    expect(await uploadReports({ ...sharing, registrationCode: 'code-1' }, (n) => saved.push(n), s)).toBe(1);
    expect(seen).toEqual([
      `POST /v1/devices/${device.id}/outcomes Bearer ${device.secret}`,
      'POST /v1/devices Bearer code-1',
      `POST /v1/devices/${fresh.id}/outcomes Bearer ${fresh.secret}`,
    ]);
    expect(saved.at(-1)).toMatchObject({ device: fresh, registrationCode: 'code-1', shareReports: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    await expect(withDevice(sharing, noSave, async () => { throw new ApiError(500); })).rejects.toMatchObject({ status: 500 }); // other errors: no re-registration
  });
});

describe('alert settings on the device', () => {
  it('rejects tampered values: a bad device, quiet hours or cap falls back to off/defaults', () => {
    expect(parseAlerts({ device: { id: '../x', secret: 'short' }, quietHours: { start: '25:00', end: '07:00' }, nightlyCap: 9, shareReports: 'yes' })).toEqual(DEFAULT_ALERTS);
    const ok = { device: { id: 'dev_12345678', secret: 's'.repeat(32) }, quietHours: { start: '23:00', end: '06:30' }, nightlyCap: 3, shareReports: true };
    const extra = { registrationCode: null, lastSync: null };
    expect(parseAlerts({ ...ok, alertsOn: false })).toEqual({ ...ok, ...extra, alertsOn: false }); // a device kept only for sharing
    expect(parseAlerts(ok)).toEqual({ ...ok, ...extra, alertsOn: true }); // saved before the flag existed: a device meant alerts on
    expect(parseAlerts({ ...ok, registrationCode: 'abc', lastSync: { kp: 6.2, timeZone: 'America/Toronto' } })).toMatchObject({ registrationCode: 'abc', lastSync: { kp: 6.2 } });
    expect(parseAlerts({ ...ok, registrationCode: 7, lastSync: { kp: 12, timeZone: 'x' } })).toMatchObject(extra);
    expect(parseAlerts({ ...ok, device: null, alertsOn: true }).alertsOn).toBe(false);
  });
  it('words the threshold as activity, never as a chance', () => {
    expect(kpWords(4.67)).toBe('Kp 4.7: active, below storm level');
    expect(kpWords(6.24)).toBe('Kp 6.2: moderate storm (G2)');
    expect(kpWords(4.67)).not.toMatch(/%/);
  });
});

describe('route hand-off', () => {
  it('sends only the destination: Apple Maps on iOS, Google Maps otherwise', () => {
    expect(routeHref({ lat: 44.107851, lon: -78.944292 }, true)).toBe('https://maps.apple.com/?daddr=44.10785,-78.94429&dirflg=d');
    expect(routeHref({ lat: 44.107851, lon: -78.944292 }, false)).toBe('https://www.google.com/maps/dir/?api=1&destination=44.10785,-78.94429&travelmode=driving');
  });
});

describe('position estimate and weather lookup', () => {
  const leg: Leg = { from: { lat: 43, lon: -80 }, to: { lat: 45, lon: -78 }, destId: 'd', startMs: null, travelMs: 100 };
  it('departure: the tap, else the leave-by once passed, else the start when there is no later leave-by', () => {
    expect(departedAt({ ...leg, startMs: 7 }, 50, 0, 10)).toBe(7);
    expect(departedAt(leg, 50, 0, 49)).toBeNull();
    expect(departedAt(leg, 50, 0, 50)).toBe(50);
    expect(departedAt(leg, null, 3, 10)).toBe(3);
    expect(departedAt(leg, 2, 3, 10)).toBe(3);
  });
  it('moves along the straight line with time, from home before leaving to the site after arrival', () => {
    expect(positionAt(leg, null, 1000)).toEqual(leg.from);
    expect(positionAt(leg, 0, 50)).toEqual({ lat: 44, lon: -79 });
    expect(positionAt(leg, 0, 500)).toEqual(leg.to);
  });
  const prov = { id: 'p', component: 'sky', provider: 'Open-Meteo', product: 'forecast', url: 'https://x.test', origin: 'live', retrievedAt: '2026-11-30T03:01:00Z', issuedAt: '2026-11-30T00:00:00Z', validFrom: null, validTo: null, licence: 'CC BY 4.0' } as const;
  const b = { slotStart: '2026-11-30T03:00:00Z', slots: 3, slotMinutes: 30 as const, provenance: [prov] };
  const site = { weather: { temperatureC: [-5, null, -7], windKmh: [10, 12, 'x'], provenanceId: 'p' } } as never;
  const now = Date.parse('2026-11-30T03:10:00Z');
  const ok = { provenanceId: 'p', forecastFrom: '2026-11-30T00:00:00Z', stale: false };
  it('reads the slot that contains the time; absent or malformed weather is null, never a default', () => {
    expect(weatherAt(site, b, '2026-11-30T03:29:00Z', now)).toEqual({ ...ok, tempC: -5, windKmh: 10 });
    expect(weatherAt(site, b, '2026-11-30T03:30:00Z', now)).toEqual({ ...ok, tempC: null, windKmh: 12 });
    expect(weatherAt(site, b, '2026-11-30T04:00:00Z', now)).toEqual({ ...ok, tempC: -7, windKmh: null });
    expect(weatherAt(site, b, '2026-11-30T04:30:00Z', now)).toBeNull();
    expect(weatherAt({} as never, b, '2026-11-30T03:00:00Z', now)).toBeNull();
  });
  it("withholds the numbers once the run is past the engine's hard cloud limit (18 h), or its provenance is missing", () => {
    const h = (x: number) => Date.parse('2026-11-30T00:00:00Z') + x * 3_600_000;
    expect(weatherAt(site, b, '2026-11-30T03:00:00Z', h(18))).toMatchObject({ tempC: -5, stale: false });
    expect(weatherAt(site, b, '2026-11-30T03:00:00Z', h(18.1))).toEqual({ tempC: null, windKmh: null, provenanceId: 'p', forecastFrom: '2026-11-30T00:00:00Z', stale: true });
    expect(weatherAt(site, { ...b, provenance: [] }, '2026-11-30T03:00:00Z', now)).toMatchObject({ tempC: null, stale: true, forecastFrom: null });
  });
});

describe('OVATION near a site', () => {
  const grid = (f: (lon: number, lat: number) => number) => ({
    'Observation Time': '2026-11-30T03:00:00Z', 'Forecast Time': '2026-11-30T03:40:00Z',
    coordinates: [279, 280, 281].flatMap((lon) => Array.from({ length: 181 }, (_, i) => [lon, i - 90, f(lon, i - 90)])),
  });
  it('takes the nearest cell (longitude 0–359) and the highest within 8° to the north', () => {
    const g = grid((lon, lat) => (lon === 281 ? lat : lon === 280 && lat === 60 ? 99 : 0));
    expect(ovationNear(g, 44.2, -79.1)).toMatchObject({ here: 44, northMax: 52, observedAt: '2026-11-30T03:00:00Z' });
    expect(ovationNear(g, 52.4, -80.2)).toMatchObject({ here: 0, northMax: 99 });
  });
  it('anything malformed is null, not zero', () => {
    expect(ovationNear({ coordinates: [] }, 44, -79)).toBeNull();
    expect(ovationNear({ ...grid(() => 5), coordinates: [[281, 44, 'x']] }, 44, -79)).toBeNull();
    expect(ovationNear(null, 44, -79)).toBeNull();
  });
});
