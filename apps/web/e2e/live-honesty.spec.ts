// Live data that is stale, unavailable or partly failing, on the iPhone viewport against the dev server.
// The /v1 API is mocked from the recorded capture (live-fixture.ts); time is set with page.clock.
// No fixed sleeps: every wait is on a locator or expect.poll.
import { expect, test, type Page } from '@playwright/test';
import { SECTION_IDS } from '../../../packages/bundle/src/snapshot.ts';
import { CAPTURE_NEWEST } from './live-fixture.ts';
import { RECORDED, banner, grabber, indexEntry, isolate, mockLive, seed, sheet } from './helpers.ts';

const at = (minutesAfterCapture: number) => new Date(Date.parse(CAPTURE_NEWEST) + minutesAfterCapture * 60_000);
const pillDetail = (page: Page) => page.locator('.pill__detail');
const collapsed = (page: Page) => sheet(page).locator('.sheet__header .collapsed');
const markers = (page: Page) => page.getByRole('region', { name: /^Map of home/ }).getByRole('button');
/** The oldest live input the bundle uses (SWPC Kp forecast, 03:00:48Z = 10:00 PM Toronto), see live/now.ts. */
const FROM = '10:00 PM';
const PERCENT = /\d\s*%|\bpercent\b/i;

/** Every chance-bearing text the user can see: the sheet with the list open, then a briefing at Full, and the map markers. */
async function visibleNumbers(page: Page): Promise<string[]> {
  await grabber(page).press('ArrowUp');
  await expect(sheet(page).locator('.dest__row').first()).toBeVisible();
  const texts = [await sheet(page).innerText()];
  await expect.poll(() => markers(page).count()).toBeGreaterThan(5);
  for (const m of await markers(page).all()) texts.push(`${await m.getAttribute('aria-label')} ${await m.innerText()}`);
  await sheet(page).locator('.dest__row').first().click();
  await grabber(page).press('ArrowUp');
  await expect(sheet(page).getByRole('heading', { name: 'Sources & freshness' })).toBeVisible();
  texts.push(await sheet(page).innerText());
  return texts.flatMap((t) => t.split('\n')).filter((l) => PERCENT.test(l));
}

async function openLive(page: Page) {
  await isolate(page);
  await mockLive(page);
  await seed(page, undefined, { defaults: true });
  await page.goto('/');
  await expect(collapsed(page)).not.toHaveAttribute('aria-busy', 'true');
}

test('live snapshots past the 3-h limit: Can\'t tell, and no percentage on the map, the list or the briefing', async ({ page }) => {
  // Control: the same snapshots 10 minutes after capture show chances, so the check below can see them.
  await page.clock.setFixedTime(at(10));
  await openLive(page);
  await expect(pillDetail(page)).toHaveText(`Live · data from ${FROM}`);
  expect((await visibleNumbers(page)).length).toBeGreaterThan(0);

  await page.clock.setFixedTime(at(4 * 60));
  await page.reload();
  await expect(collapsed(page)).not.toHaveAttribute('aria-busy', 'true');
  await expect(pillDetail(page)).toHaveText(`Live · data from ${FROM} Nov 29`); // past midnight in Toronto, so dated
  await expect(page.locator('.pill__state')).toHaveText('Not current');
  await expect(collapsed(page)).toContainText(/withheld|out of date|Can.t tell/i);
  expect(await visibleNumbers(page)).toEqual([]);
  await expect(sheet(page).getByText(/Forecast data is 4 h old/).first()).toBeVisible();
});

test('the server answers 503 for every section: recorded data with a "Live unavailable" banner, never a live pill', async ({ page }) => {
  const asked: string[] = [];
  page.on('response', (r) => { if (r.url().includes('/v1/snapshot/')) asked.push(`${new URL(r.url()).pathname} ${r.status()}`); });
  await isolate(page); // answers every /v1 request with 503
  await seed(page, undefined, { defaults: true });
  await page.goto('/');
  await expect(banner(page)).toContainText(`Live unavailable · ${indexEntry(RECORDED).label}`);
  await expect(pillDetail(page)).not.toContainText('Live');
  expect(asked.sort()).toEqual(SECTION_IDS.map((s) => `/v1/snapshot/${s} 503`).sort());
});

/** Live at capture + 10 min with a running clock; then space stops answering while the other sections still do. */
async function liveThenSpaceFails(page: Page) {
  await page.clock.install({ time: at(10) });
  await openLive(page);
  await expect(pillDetail(page)).toHaveText(`Live · data from ${FROM}`);
  await page.route('**/v1/snapshot/space', (route) => route.abort('connectionfailed'));
}

test('live, then the space snapshot fails: the line says it can\'t update and Sources keep counting the age', async ({ page }) => {
  await liveThenSpaceFails(page);
  await grabber(page).press('ArrowUp');
  await sheet(page).locator('.dest__row').first().click();
  await grabber(page).press('ArrowUp');
  // GFZ Last-Modified 02:06:56Z; at 03:11:26Z it is 1 h 5 min old.
  const gfz = sheet(page).locator('.source').filter({ hasText: 'Activity forecast (GFZ ensemble)' });
  await expect(gfz).toContainText('1 h 5 min before the reference time');

  await page.clock.fastForward('05:00'); // the 5-minute space revalidation fires and fails
  await expect(pillDetail(page)).toHaveText(`Can't update · data from ${FROM}`);
  await expect(gfz).toContainText('1 h 10 min before the reference time');
});

// A 5xx from /v1/snapshot (no service worker) reads "Can't update", the same as a network failure.
test('live, then the space snapshot answers 503: the line says it can\'t update', async ({ page }) => {
  await page.clock.install({ time: at(10) });
  await openLive(page);
  await expect(pillDetail(page)).toHaveText(`Live · data from ${FROM}`);
  let served = 0;
  await page.route('**/v1/snapshot/space', (route) => { served++; return route.fulfill({ status: 503, json: { error: 'unavailable' } }); });
  await page.clock.fastForward('05:00');
  await expect.poll(() => served).toBeGreaterThan(0);
  await expect(pillDetail(page)).toHaveText(`Can't update · data from ${FROM}`, { timeout: 5_000 });
});

test('no layout shift: the pill and the sheet keep their boxes through Live, Can\'t update and Offline', async ({ page, context }) => {
  await liveThenSpaceFails(page);
  const boxes = async () => ({ pill: await page.locator('.pill').boundingBox(), sheet: await sheet(page).boundingBox() });
  const live = await boxes();
  await page.clock.fastForward('05:00');
  await expect(pillDetail(page)).toHaveText(`Can't update · data from ${FROM}`);
  const cantUpdate = await boxes();
  await context.setOffline(true);
  await page.clock.fastForward('05:00');
  await expect(pillDetail(page)).toHaveText(`Offline — data from ${FROM}`);
  const offline = await boxes();
  expect(live.pill).not.toBeNull();
  expect([cantUpdate, offline]).toEqual([live, live]);
});
