// Phase 5 trip experience on the iPhone viewport: live re-evaluation with a deterioration notice and a reroute card,
// the leave-by countdown, conditions and clothing, the outcome report at the site and on the next open, the
// destination-only route hand-off, and the alerts settings with a mocked PushManager and Worker API.
// Live data is the recorded capture edited by trip-fixture.ts and served as /v1 snapshots; time is page.clock.
// No fixed sleeps: every wait is on a locator or expect.poll.
import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { SNAPSHOT_CONTENT_TYPE } from '../../../packages/bundle/src/snapshot-codec.ts';
import type { SectionId } from '../../../packages/bundle/src/snapshot.ts';
import { MAY, TORONTO, grabber, isolate, mockLive, seed, sheet } from './helpers.ts';
import { CAPTURE_NEWEST, CAPTURE_SECTIONS } from './live-fixture.ts';
import { seedIndex, tripFramed, type TripNight } from './trip-fixture.ts';

const SHOTS = 'C:/Users/umais/AppData/Local/Temp/claude/c50406e855c725e5/e5b35064-4d99-41be-988f-b1f202d5542c/scratchpad/p5b/';
mkdirSync(SHOTS, { recursive: true });
const at = (min: number) => new Date(Date.parse(CAPTURE_NEWEST) + min * 60_000);
const PORT_PERRY = 'Port Perry boat launch (Lake Scugog)';
const ACTIVE: TripNight = { kp: 8, weather: { tempC: -12, windKmh: 20 } };

/** Serves `night` as every /v1 snapshot; `serve.set(...)` swaps it (new ETag and fetch time, so the page rebuilds). */
async function serveNights(page: Page, first: TripNight) {
  let night = first;
  let version = 1;
  const cache = new Map<string, Uint8Array>();
  await page.route('**/v1/snapshot/*', (route) => {
    const section = new URL(route.request().url()).pathname.split('/').pop() as SectionId;
    if (!CAPTURE_SECTIONS.includes(section)) return route.fulfill({ status: 404 });
    const key = `${version}|${section}`;
    if (!cache.has(key)) cache.set(key, tripFramed(section, night));
    return route.fulfill({ status: 200, body: Buffer.from(cache.get(key)!), headers: { 'Content-Type': SNAPSHOT_CONTENT_TYPE, ETag: `"${section}-${version}"` } });
  });
  return { set: (n: TripNight, fetchedMin: number) => { night = { ...n, fetchedAt: at(fetchedMin).toISOString() }; version++; } };
}

async function startExpedition(page: Page, row: RegExp): Promise<Locator> {
  await expect(sheet(page).locator('.sheet__header .collapsed')).not.toHaveAttribute('aria-busy', 'true');
  await grabber(page).press('ArrowUp');
  await sheet(page).locator('.dest__row').filter({ hasText: row }).click();
  await sheet(page).getByRole('button', { name: 'Start expedition' }).click();
  return page.getByRole('dialog', { name: new RegExp(`^${row.source.replace('^', '')}`) });
}

test('live expedition: leave-by countdown, then a 10-minute check shows a deterioration notice and a reroute card', async ({ page }) => {
  await page.clock.install({ time: at(10) }); // 10:11 PM Toronto
  await isolate(page);
  const serve = await serveNights(page, ACTIVE);
  await seed(page, undefined, { defaults: true }); // Toronto, 3 h max drive
  await page.goto('/');
  const exp = await startExpedition(page, /^Port Perry/);
  await expect(exp.getByRole('heading', { name: PORT_PERRY })).toBeVisible();

  // Leave-by countdown before departure (leave by 10:23 PM, shown rounded down to 10:20 PM).
  const leave = exp.getByRole('region', { name: 'Leave by' });
  await expect(leave).toContainText('Leave by 10:20 PM');
  await expect(leave).toContainText('in 13 min');
  await page.clock.fastForward('05:00');
  await expect(leave).toContainText('in 8 min');
  await leave.getByRole('button', { name: 'Leaving now' }).click();
  await expect(leave).toBeHidden();
  await expect(exp.getByText(/^ETA ≈11:4\d PM · in /)).toBeVisible();

  // Conditions and clothing from site.weather: −12 °C, 20 km/h → wind chill −20, ECCC moderate risk.
  await expect(exp.locator('.xcond').first()).toContainText('-12 °C, wind 20 km/h');
  await expect(exp.locator('.xcond').first()).toContainText(/Forecast from \d+:\d\d (AM|PM)/); // always dated
  await expect(exp.locator('.xcond').first()).toContainText('Wind chill-20');
  await expect(exp.locator('.xclothing')).toContainText('Feels like -20 °C at its coldest · Moderate risk');
  await exp.locator('.xconds').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}conditions-clothing.png` });
  await exp.locator('.exp__scroll').evaluate((el) => el.scrollTo(0, 0));

  // Clouds move in over Port Perry only. The sky shard is revalidated every 30 min; the trip re-checks every 10.
  serve.set({ ...ACTIVE, cloudyAt: [seedIndex('on-0003')] }, 30);
  await page.clock.fastForward('30:00');
  const notice = exp.getByRole('status').filter({ hasText: /^Got worse: Promising → Developing$/ });
  await expect.poll(async () => {
    if (await notice.isVisible()) return true;
    await page.clock.fastForward('10:00');
    return notice.isVisible();
  }, { intervals: [500], timeout: 20_000 }).toBe(true);
  await expect(notice.locator('button, input, select')).toHaveCount(0); // glanceable: nothing to answer

  const card = exp.getByRole('region', { name: 'A better option' });
  await expect(card).toContainText('Current');
  await expect(card).toContainText(PORT_PERRY);
  await expect(card).toContainText('Check park rules'); // the alternative's access caveat travels with it
  await expect(card).toContainText('Long Sault Conservation Area parking');
  await expect(card).toContainText(/Adds about \d+ min of driving|No extra driving/);
  await notice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}expedition-deterioration-reroute.png` });

  await card.getByRole('button', { name: /^Switch to Long Sault/ }).click();
  const switched = page.getByRole('dialog', { name: 'Long Sault Conservation Area parking' }); // the dialog is named by its heading
  await expect(switched).toBeVisible();
  await expect(switched.getByRole('status').filter({ hasText: /^Got worse/ })).toHaveCount(0);
  await expect(switched.getByRole('region', { name: 'A better option' })).toHaveCount(0);
});

test('route hand-off: the maps link carries only the destination, in the briefing and in the expedition', async ({ page }) => {
  await isolate(page);
  await seed(page, MAY);
  await page.goto('/');
  await grabber(page).press('ArrowUp');
  await sheet(page).locator('.dest__row').filter({ hasText: /^Sunset Point Beach/ }).click();
  const expected = 'https://www.google.com/maps/dir/?api=1&destination=44.50766,-80.20203&travelmode=driving';
  const route = sheet(page).getByRole('link', { name: /^Route/ });
  await expect(route).toHaveAttribute('href', expected);
  const href = (await route.getAttribute('href'))!;
  expect(href).not.toMatch(/origin|saddr|43\.65|79\.38/);
  await sheet(page).getByRole('button', { name: 'Start expedition' }).click();
  await expect(page.getByRole('dialog', { name: /^Sunset Point Beach/ }).getByRole('link', { name: /^Route/ })).toHaveAttribute('href', expected);
  expect(`${TORONTO.lat},${TORONTO.lon}`).toBe('43.65,-79.38'); // the start point the link must not contain
});

test('outcome report at the site, then asked again on the next open; nothing is sent while sharing is off', async ({ page }) => {
  const outcomesPosted: string[] = [];
  await page.clock.install({ time: at(10) });
  await isolate(page);
  await serveNights(page, ACTIVE);
  await page.route('**/v1/ovation', (route) => route.fulfill({
    json: { 'Observation Time': at(95).toISOString(), 'Forecast Time': at(130).toISOString(), 'Data Format': '[Longitude, Latitude, Aurora]', coordinates: Array.from({ length: 181 }, (_, i) => [281, i - 90, i - 90 === 44 ? 3 : i - 90 === 50 ? 22 : 0]) },
  }));
  page.on('request', (r) => { if (/\/outcomes$/.test(new URL(r.url()).pathname)) outcomesPosted.push(r.url()); });
  await seed(page, undefined, { defaults: true });
  await page.goto('/');
  const exp = await startExpedition(page, /^Port Perry/);
  await exp.getByRole('button', { name: 'Leaving now' }).click();
  await page.clock.fastForward('01:30:00');
  await expect(exp.getByText('You are at')).toBeVisible();

  // Where to look and the OVATION nowcast, at the site.
  await expect(exp.locator('.xlook')).toHaveText(/^Look north/);
  await expect(exp.getByText('Overhead probability from NOAA OVATION, not a sighting chance')).toBeVisible();
  await expect(exp.locator('.xovation')).toContainText('Here 3% · highest within view to the north 22%');
  await exp.locator('.xlookbox').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}where-to-look-compass.png` });

  await exp.getByRole('group', { name: 'Did you see it with your eyes?' }).getByRole('radio', { name: 'Yes' }).check();
  await exp.getByRole('group', { name: 'Did your phone camera show it?' }).getByRole('radio', { name: 'Yes' }).check();
  await exp.getByRole('group', { name: 'How was the sky?' }).getByRole('radio', { name: 'Partly cloudy' }).check();
  await exp.getByRole('button', { name: 'Save report' }).click();
  await expect(exp.getByRole('status').filter({ hasText: /^Saved at \d+:\d\d (PM|AM)\.$/ })).toBeVisible();
  await exp.getByRole('button', { name: 'Exit' }).click();

  // The next open, after the arrival time: asked again, with the answers given at the site filled in.
  await page.reload();
  const ask = page.getByRole('dialog', { name: `How did it go at ${PORT_PERRY}?` });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('group', { name: 'How was the sky?' }).getByRole('radio', { name: 'Partly cloudy' })).toBeChecked();
  await ask.getByRole('group', { name: 'How was the sky?' }).getByRole('radio', { name: 'Clear' }).check();
  await ask.getByRole('button', { name: 'Save report' }).click();
  await expect(ask.getByRole('status')).toHaveText('Saved. Thank you.');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('aurora.outcomes.v2') ?? '[]') as Record<string, unknown>[]);
  expect(stored.map((r) => [r.siteId, r.mode, r.asked, r.eye, r.camera, r.sky])).toEqual([
    ['on-0003', 'live', 'site', 'yes', 'yes', 'partly'],
    ['on-0003', 'live', 'next-open', 'yes', 'yes', 'clear'],
  ]);
  await ask.getByRole('button', { name: 'Done' }).click();
  await expect(ask).toBeHidden();
  await page.reload();
  await expect(sheet(page)).toBeVisible();
  await expect(page.getByRole('dialog', { name: /^How did it go/ })).toHaveCount(0); // asked once
  expect(outcomesPosted).toEqual([]);
});

test('alerts settings: permission from a tap, threshold synced with no location, test alert, health, re-sync on open, delete', async ({ page }) => {
  const calls: { method: string; path: string; auth: string | null; body: Record<string, unknown> | null }[] = [];
  await page.clock.install({ time: at(10) });
  await isolate(page);
  await mockLive(page);
  await page.addInitScript(() => {
    const w = window as unknown as { __perm: number; __subscribed: unknown[]; __unsubscribed: number };
    w.__perm = 0; w.__subscribed = []; w.__unsubscribed = 0;
    // Permission and subscription survive a reload, as they would in the browser.
    const permission = () => (sessionStorage.getItem('perm') ?? 'default') as NotificationPermission;
    Object.defineProperty(Notification, 'permission', { get: permission });
    Notification.requestPermission = async () => { w.__perm++; sessionStorage.setItem('perm', 'granted'); return 'granted'; };
    const fake = { endpoint: 'https://push.example.test/abc', toJSON: () => ({ endpoint: 'https://push.example.test/abc', keys: { p256dh: 'BPk', auth: 'au' } }), unsubscribe: async () => { w.__unsubscribed++; sessionStorage.removeItem('sub'); return true; } };
    const sub = () => (sessionStorage.getItem('sub') ? fake : null);
    const reg = { pushManager: { getSubscription: async () => sub(), subscribe: async (o: unknown) => { w.__subscribed.push(o); sessionStorage.setItem('sub', '1'); return fake; } } };
    Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) });
  });
  const KEY = `B${'A'.repeat(86)}`;
  let checked = false; // the server's alert tick has not run for this device yet
  // This server requires a registration code before it registers a phone.
  await page.route('**/v1/push/public-key', (r) => r.fulfill({ json: { key: KEY, registrationCode: true } }));
  await page.route(/\/v1\/devices(\/.*)?$/, (r) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    calls.push({ method: req.method(), path, auth: req.headers().authorization ?? null, body: req.postData() ? JSON.parse(req.postData()!) : null });
    if (req.method() === 'POST' && path === '/v1/devices') {
      return calls.at(-1)!.auth === 'Bearer good-code' // the code goes as a Bearer token
        ? r.fulfill({ status: 201, json: { deviceId: 'dev_abcdef12', deviceSecret: 's'.repeat(43) } })
        : r.fulfill({ status: 403, json: { error: 'forbidden' } });
    }
    if (req.method() === 'GET') return r.fulfill({ json: { lastCheckedAt: checked ? at(30).toISOString() : null, lastSentAt: null, healthy: true } });
    return r.fulfill({ status: req.method() === 'POST' ? 202 : 204 });
  });
  await seed(page, undefined, { defaults: true });
  await page.goto('/');
  await page.getByRole('button', { name: 'Preferences' }).click();
  const prefs = page.getByRole('dialog', { name: 'Preferences' });
  const group = prefs.getByRole('region', { name: 'Alerts' });
  await group.scrollIntoViewIfNeeded();
  await expect(group).toContainText('we check clouds when you open the app');
  await expect(group).toContainText('add Aurora to your Home Screen');
  await expect(group.locator('.prefs__threshold')).toHaveText(/^Threshold: Kp \d\.\d: /); // once live data is in
  const thresholdText = (await group.locator('.prefs__threshold').innerText()).match(/Kp (\d\.\d)/)?.[1];
  expect(thresholdText).toBeTruthy();
  expect(await page.evaluate(() => (window as unknown as { __perm: number }).__perm)).toBe(0); // nothing asked before the tap

  const code = group.getByRole('textbox', { name: 'Registration code' });
  const status = group.getByRole('status').first();
  await code.fill('nope');
  await group.getByRole('button', { name: 'Turn on alerts' }).click();
  await expect(status).toHaveText('That registration code was not accepted. Check it and try again.');
  expect(await page.evaluate(() => (window as unknown as { __perm: number }).__perm)).toBe(1); // asked from the tap
  expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  await code.fill('good-code');
  await group.getByRole('button', { name: 'Turn on alerts' }).click();
  await expect(status).toHaveText('Alerts on. A test alert is on its way; it keeps this phone registered.');
  await expect(code).toBeHidden(); // registered: no code field any more
  // Registered, settings sent, then a test alert at once (a device with no accepted push within 48 h is evicted).
  expect(calls.slice(-3).map((c) => `${c.method} ${c.path}`)).toEqual(['POST /v1/devices', 'PUT /v1/devices/dev_abcdef12/alerts', 'POST /v1/devices/dev_abcdef12/test']);
  const put = calls.find((c) => c.method === 'PUT')!;
  expect(put.path).toBe('/v1/devices/dev_abcdef12/alerts');
  expect(put.auth).toBe(`Bearer ${'s'.repeat(43)}`);
  expect(put.body).toEqual({ subscription: { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'BPk', auth: 'au' } }, kpThreshold: expect.any(Number), quietHours: null, nightlyCap: 2 });
  expect((put.body!.kpThreshold as number).toFixed(1)).toBe(thresholdText);
  expect(JSON.stringify(calls)).not.toMatch(/lat|lon|43\.6|79\.3/); // no location ever leaves the phone
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aurora.alerts.v1')!).device.id)).toBe('dev_abcdef12');

  await group.getByRole('checkbox', { name: 'Quiet hours' }).check();
  await expect.poll(() => calls.filter((c) => c.method === 'PUT').at(-1)?.body?.quietHours).toEqual({ start: '23:00', end: '07:00', timeZone: 'America/Toronto' });
  await group.getByRole('radio', { name: '3 a night' }).click();
  await expect.poll(() => calls.filter((c) => c.method === 'PUT').at(-1)?.body?.nightlyCap).toBe(3);
  await group.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(status).toHaveText('Test alert sent. It should arrive within a minute.');
  expect(calls.some((c) => c.method === 'POST' && c.path === '/v1/devices/dev_abcdef12/test')).toBe(true);

  checked = true; // the alert tick ran at 10:31 PM
  await prefs.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Preferences' }).click();
  await expect(status).toHaveText('Alerts healthy, last checked 10:31 PM');
  await group.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}alerts-settings.png` });

  // Every open recomputes the threshold and re-syncs it.
  const puts = calls.filter((c) => c.method === 'PUT').length;
  await page.reload();
  await expect.poll(() => calls.filter((c) => c.method === 'PUT').length).toBe(puts + 1);

  await page.getByRole('button', { name: 'Preferences' }).click();
  await group.getByRole('button', { name: 'Turn off and delete everything' }).click();
  await expect(status).toHaveText('Alerts off. The server record for this phone is deleted.');
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/v1/devices/dev_abcdef12', auth: `Bearer ${'s'.repeat(43)}` });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aurora.alerts.v1')!).device)).toBeNull();
  expect(await page.evaluate(() => (window as unknown as { __unsubscribed: number }).__unsubscribed)).toBe(1);

  // Sharing reports with alerts off registers the phone without a subscription; turning it off deletes that record.
  const share = group.getByRole('checkbox', { name: 'Share my reports' });
  const before = calls.length;
  await code.fill('good-code');
  await share.click(); // the box follows the saved setting, which changes once the server has answered
  await expect(share).toBeChecked();
  await expect(status).toHaveText('Sharing on.');
  expect(calls.slice(before).map((c) => `${c.method} ${c.path}`)).toEqual(['POST /v1/devices']);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aurora.alerts.v1')!))).toMatchObject({ device: { id: 'dev_abcdef12' }, alertsOn: false, shareReports: true });
  await expect(group.getByRole('button', { name: 'Turn on alerts' })).toBeVisible();
  await share.click();
  await expect(share).not.toBeChecked();
  await expect(status).toHaveText('Sharing off. The server record for this phone is deleted.');
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/v1/devices/dev_abcdef12' });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aurora.alerts.v1')!).device)).toBeNull();
});
