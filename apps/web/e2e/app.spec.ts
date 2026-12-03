// End-to-end on an iPhone-sized viewport (393×852 @3x, touch) against the Vite dev server and the real
// recorded/replay bundles. Every wait is on a real condition (locators, expect.poll); no fixed sleeps.
import { expect, test, type Page } from '@playwright/test';
import { MAY, RECORDED, TOP, TORONTO, banner, disclosure, expectSheetTop, grabber, indexEntry, isolate, mockLive, seed, sheet, type SeedOptions } from './helpers.ts';

const RANGE = /\d+–\d+%/;
const POINT = /~\d+%|<5%/;
const LONG_DRIVE_LINE = 'Experimental estimate. Check again before you leave.';
const collapsed = (page: Page) => sheet(page).locator('.sheet__header .collapsed');
const mapMarker = (page: Page, name: RegExp) => page.getByRole('region', { name: /^Map of home/ }).getByRole('button', { name });
const listRow = (page: Page, name: RegExp) => sheet(page).locator('.dest__row').filter({ hasText: name });

async function open(page: Page, source?: string, opts?: SeedOptions) {
  await isolate(page);
  await seed(page, source, opts);
  await page.goto('/');
  await expect(collapsed(page)).not.toHaveAttribute('aria-busy', 'true');
  await expect(collapsed(page)).toContainText(/\S/);
}

async function chooseSource(page: Page, label: RegExp) {
  await banner(page).click();
  const dialog = page.getByRole('dialog', { name: 'Data source' });
  await dialog.getByRole('radio', { name: label }).click();
  await expect(dialog.getByRole('radio', { name: label })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
}

test('first load: recorded banner, Quiet pill, calm collapsed message', async ({ page }) => {
  // Only the start point is stored: every other preference (drive, highlight state...) is the real default.
  await open(page, undefined, { defaults: true });
  expect(await page.evaluate(() => localStorage.getItem('aurora.prefs.v1'))).not.toContain('minState');
  // isolate() makes the Aurora server answer 503, so live falls back to recorded data and says why.
  await expect(banner(page)).toContainText('Live unavailable');
  await expect(banner(page)).toContainText(indexEntry(RECORDED).label);
  await expect(banner(page)).toContainText('RECORDED');
  await expect(page.locator('.pill__state')).toHaveText('Quiet');
  await expect(collapsed(page)).toContainText('Nothing worth a trip tonight');
  await expectSheetTop(page, TOP.collapsed);
});

test('live from snapshots in the legacy JSON format: still read, Live is shown', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-30T03:11:26Z'));
  await isolate(page);
  await mockLive(page, 'legacy');
  await seed(page, undefined, { defaults: true });
  await page.goto('/');
  await expect(page.locator('.pill__detail')).toHaveText('Live · data from 10:00 PM');
  await expect(banner(page)).toHaveCount(0);
});

test('live: server snapshots are built on the device; Live is first and chosen, with no "not live" banner', async ({ page }) => {
  // 10 minutes after the newest captured response, so the data is fresh. Timers keep running.
  await page.clock.setFixedTime(new Date('2026-11-30T03:11:26Z'));
  await isolate(page);
  await mockLive(page);
  await seed(page, undefined, { defaults: true });
  await page.goto('/');
  // The oldest live space/sky response (SWPC Kp forecast, 03:00:48Z), not the newest (ERA5 at 03:01:26Z).
  await expect(page.locator('.pill__detail')).toHaveText('Live · data from 10:00 PM');
  await expect(collapsed(page)).not.toHaveAttribute('aria-busy', 'true');
  await expect(banner(page)).toHaveCount(0);
  await page.locator('.pill').click();
  const dialog = page.getByRole('dialog', { name: 'Data source' });
  await expect(dialog.getByRole('radio').first()).toHaveAccessibleName(/^LIVE/);
  await expect(dialog.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true');
  // The isolate() mock answers /v1/status with 503: the panel says so in words.
  await expect(dialog).toContainText("Couldn't reach the Aurora server for its status.");
  await expect(dialog).toContainText(/no snapshot from the server|responses retrieved/);
});

test('source picker: May 2024 replay shows a Promising, Experimental verdict with a chance', async ({ page }) => {
  await open(page, RECORDED);
  await chooseSource(page, /Replay: 10–11 May 2024/);
  await expect(banner(page)).toContainText('Replay: 10–11 May 2024');
  await expect(banner(page)).toContainText('REPLAY');
  await expect(page.locator('.pill__state')).toHaveText('Opportunity');
  await expect(collapsed(page)).toContainText('Promising opportunity');
  await expect(collapsed(page)).toContainText('Experimental');
  await expect(collapsed(page).locator('.chance__point')).toHaveText(POINT);
});

test('detents: drag and keyboard move the sheet, and each detent sits at the same y for every data source', async ({ page }) => {
  await open(page, RECORDED);
  const tops: Record<string, number[]> = {};
  const measure = async () => {
    for (const d of ['collapsed', 'half', 'full'] as const) {
      if (d === 'half') {
        // Drag the header up ~200 px with the pointer (a quick flick moves exactly one detent).
        const box = (await sheet(page).locator('.sheet__header').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + 110);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, box.y - 90, { steps: 8 });
        await page.mouse.up();
      }
      if (d === 'full') await grabber(page).press('ArrowUp');
      await expect(grabber(page)).toHaveAccessibleName(new RegExp(`^Sheet, ${d === 'collapsed' ? 'collapsed' : `${d} height`}\\.`));
      await expectSheetTop(page, TOP[d]);
      (tops[d] ??= []).push(Math.round((await sheet(page).boundingBox())!.y));
    }
    await grabber(page).press('ArrowDown');
    await grabber(page).press('ArrowDown');
    await expectSheetTop(page, TOP.collapsed);
  };
  await measure();
  await chooseSource(page, /Replay: 10–11 May 2024/);
  await expect(collapsed(page)).toContainText('Promising opportunity');
  await measure();
  expect(tops).toEqual({ collapsed: [TOP.collapsed, TOP.collapsed], half: [TOP.half, TOP.half], full: [TOP.full, TOP.full] });
});

test('marker tap opens the briefing at Half; Full shows timeline, reasons, risks, access and sources', async ({ page }) => {
  await open(page, MAY);
  await mapMarker(page, /^Sunset Point Beach/).tap();
  await expect(grabber(page)).toHaveAccessibleName(/^Sheet, half height\./);
  await expectSheetTop(page, TOP.half);
  const briefing = sheet(page).getByRole('article', { name: /^Trip briefing: Sunset Point Beach/ });
  await expect(briefing).toBeVisible();

  await grabber(page).press('ArrowUp');
  await expectSheetTop(page, TOP.full);
  await expect(briefing.getByRole('slider', { name: 'Timeline, scrub to read values' })).toBeVisible();
  for (const h of ['Why this destination?', 'What could go wrong', 'At the site', 'Sources & freshness']) {
    await expect(briefing.getByRole('heading', { name: h, exact: true })).toBeVisible();
  }
  await expect(briefing.locator('.access').getByText('Public parking, hours unknown')).toBeVisible(); // "At the site", not the stop rows
  const sources = briefing.locator('.sources');
  for (const origin of ['Observed', 'Reconstructed', 'Archived forecast', 'Derived']) {
    await expect(sources.locator('.tag--origin', { hasText: origin }).first()).toBeVisible();
  }
  for (const line of disclosure(MAY)) await expect(briefing.locator('.disclosure', { hasText: line.slice(0, 60) })).toHaveCount(1);
});

test('the long-drive line shows exactly once for a site over 2 h, and never for a short drive', async ({ page }) => {
  await open(page, MAY);
  await grabber(page).press('ArrowUp');
  await listRow(page, /^Lennox & Addington/).click(); // ≈3 h 25 min
  await grabber(page).press('ArrowUp');
  await expect(sheet(page).getByRole('article', { name: /^Trip briefing: Lennox/ })).toBeVisible();
  await expect(sheet(page).getByText(LONG_DRIVE_LINE, { exact: true })).toHaveCount(1);

  await sheet(page).getByRole('button', { name: /All destinations/ }).click();
  await listRow(page, /^Port Perry/).click(); // ≈1 h
  await expect(sheet(page).getByRole('article', { name: /^Trip briefing: Port Perry/ })).toBeVisible();
  await expect(sheet(page).getByText(LONG_DRIVE_LINE, { exact: true })).toHaveCount(0);
});

test('expedition: passengers view, fast-forward to the site, red light, outcome saved on device, exit', async ({ page }) => {
  await open(page, MAY);
  await grabber(page).press('ArrowUp');
  await listRow(page, /^Sunset Point Beach/).click();
  await sheet(page).getByRole('button', { name: 'Start expedition' }).click();

  const exp = page.getByRole('dialog', { name: 'Sunset Point Beach, Collingwood' });
  await expect(exp.getByText('For passengers')).toBeVisible();
  await expect(exp.getByText('Heading to')).toBeVisible();
  const ff = exp.getByRole('button', { name: /^Fast-forward replay time by 30 minutes/ });
  await expect.poll(async () => {
    if (await exp.getByText('You are at').isVisible()) return true;
    await ff.click();
    return exp.getByText('You are at').isVisible();
  }, { intervals: [0], timeout: 10_000 }).toBe(true);

  const red = exp.getByRole('switch', { name: 'Red-light mode' });
  await red.check();
  await expect(exp).toHaveClass(/exp--red/);

  await expect(exp.getByText('Saved on this device only. Nothing is sent.')).toBeVisible();
  await exp.getByRole('group', { name: 'Did you see it with your eyes?' }).getByRole('radio', { name: 'No' }).check();
  await exp.getByRole('group', { name: 'Did your phone camera show it?' }).getByRole('radio', { name: "Didn't try" }).check();
  await exp.getByRole('group', { name: 'How was the sky?' }).getByRole('radio', { name: 'Clouded out' }).check();
  await exp.getByRole('button', { name: 'Save report' }).click();
  await expect(exp.getByRole('status').filter({ hasText: /^Saved at .* \(replay time\)\.$/ })).toBeVisible();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('aurora.outcomes.v2') ?? '[]'));
  expect(stored).toEqual([expect.objectContaining({ siteId: 'on-0005', bundleId: expect.any(String), mode: 'replay', eye: 'no', camera: 'not-tried', sky: 'clouded', asked: 'site' })]);
  // A replay is practice: it never sets up the "next open" question.
  expect(await page.evaluate(() => localStorage.getItem('aurora.trip.pending.v1'))).toBeNull();

  await exp.getByRole('button', { name: 'Exit' }).click();
  await expect(exp).toBeHidden();
  await expect(page.getByRole('region', { name: /^Map of home/ })).toBeVisible();
  await expect(sheet(page)).toBeVisible();
});

test.describe('privacy: the start point never leaves the device', () => {
  const leaks = (reqs: { url: string; body: string }[], needles: string[]) => reqs.filter((r) => needles.some((n) => r.url.includes(n) || r.body.includes(n)));
  const capture = (page: Page) => {
    const reqs: { url: string; body: string }[] = [];
    page.on('request', (r) => reqs.push({ url: r.url(), body: r.postData() ?? '' }));
    return reqs;
  };

  test('preset city: set it, reload, no request carries the coordinates', async ({ page }) => {
    await isolate(page);
    const reqs = capture(page);
    await page.goto('/');
    await expect(collapsed(page)).toContainText('Where are you starting from?');
    await page.getByRole('button', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByRole('combobox', { name: 'City' }).selectOption({ label: 'Toronto' });
    await prefs.getByRole('button', { name: 'Done' }).click();
    await expect(collapsed(page)).toContainText('Nothing worth a trip tonight');
    await page.reload();
    await expect(collapsed(page)).toContainText('Nothing worth a trip tonight');
    // The origin really was stored, and requests (bundles, map resources) really were made.
    expect(await page.evaluate(() => localStorage.getItem('aurora.prefs.v1'))).toContain(String(TORONTO.lat));
    expect(reqs.filter((r) => r.url.includes('/data/bundles/')).length).toBeGreaterThanOrEqual(2);
    expect(leaks(reqs, [String(TORONTO.lat), String(Math.abs(TORONTO.lon))])).toEqual([]);
  });

  test('device location: precise fix, reload, no request carries it (even rounded)', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 43.6532, longitude: -79.3832 });
    await isolate(page);
    const reqs = capture(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByRole('button', { name: 'Use my location' }).click();
    await expect(prefs.locator('.prefs__value')).toHaveText('My location');
    await prefs.getByRole('button', { name: 'Done' }).click();
    await page.reload();
    await expect(collapsed(page)).toContainText('Nothing worth a trip tonight');
    expect(leaks(reqs, ['43.65', '79.38'])).toEqual([]);
  });
});

test.describe('honesty', () => {
  /** Visible text nodes in the sheet that state a sighting chance, with the text of their summary block. */
  const chanceFigures = (page: Page) =>
    sheet(page).evaluate((root) => {
      const re = /~\d+%|<5%|\d+–\d+%|\bchance\b[^.]*?\d+%/i;
      const out: { text: string; block: string }[] = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement;
        if (!el || !el.checkVisibility() || !re.test(n.textContent ?? '')) continue;
        const block = el.closest<HTMLElement>('.collapsed, .dest__row, .tile, .verdict, .notes, .block, .times') ?? el;
        out.push({ text: (n.textContent ?? '').trim(), block: block.innerText });
      }
      return out;
    });

  test('no "~0%" anywhere: a zero chance reads "<5%"', async ({ page }) => {
    await open(page, RECORDED);
    await grabber(page).press('ArrowUp');
    await expect(sheet(page).locator('.dest__pct').first()).toHaveText('<5%');
    await listRow(page, /^Port Perry/).click();
    await grabber(page).press('ArrowUp');
    await expect(sheet(page).locator('.tile').filter({ hasText: 'Sighting chance' })).toContainText('<5%');
    await expect(page.locator('body')).not.toContainText(/~0%/);
    await chooseSource(page, /Replay: 10–11 May 2024/);
    await expect(collapsed(page)).toContainText('Promising opportunity');
    await expect(page.locator('body')).not.toContainText(/~0%/);
  });

  test('chance summaries (collapsed, list rows, chance tile) carry "Experimental" and a range', async ({ page }) => {
    // PRODUCT_SPEC §3: every chance is labelled Experimental and shown as a range, not a bare point.
    // innerText applies CSS text-transform (the tag renders "EXPERIMENTAL"), so match case-insensitively.
    await open(page, MAY);
    await grabber(page).press('ArrowUp');
    const texts = [await collapsed(page).innerText(), ...(await sheet(page).locator('.dest__row').allInnerTexts())];
    await listRow(page, /^Sunset Point Beach/).click();
    await grabber(page).press('ArrowUp');
    texts.push(await sheet(page).locator('.tile').filter({ hasText: 'Sighting chance' }).innerText());
    expect(texts.length).toBeGreaterThanOrEqual(8);
    for (const text of texts) {
      expect.soft(text).toMatch(/experimental/i);
      expect.soft(text).toMatch(RANGE);
    }
  });

  test('every chance figure in the briefing sits in a block labelled "Experimental"', async ({ page }) => {
    // KNOWN BUG: the verdict reason reads "Drive-adjusted chance 50%, …" (bare, unlabelled, and a different
    // number from the ~75% headline), and the wide-range note "The range is wide (0–100%)" has no label.
    await open(page, MAY);
    await grabber(page).press('ArrowUp');
    await listRow(page, /^Sunset Point Beach/).click();
    await grabber(page).press('ArrowUp');
    await expect(sheet(page).getByRole('heading', { name: 'Sources & freshness' })).toBeVisible();
    const figures = await chanceFigures(page);
    expect(figures.length).toBeGreaterThan(3);
    expect(figures.filter((f) => !/experimental/i.test(f.block))).toEqual([]);
  });
});

test.describe('access, caps and defaults', () => {
  const CLOSED = 'Closed at night · not recommended';

  test('closed-at-night sites are tagged in rows, on markers and in the verdict; starting there needs a confirmation quoting the rule', async ({ page }) => {
    test.slow(); // waits on the map's load event (see the marker check below)
    await open(page, MAY, { maxDriveMin: 180 });
    await grabber(page).press('ArrowUp');
    await sheet(page).getByRole('radio', { name: 'Closest' }).click();
    for (const name of [/^Mono Cliffs/, /^Sibbald Point/, /^Belwood Lake/]) {
      await expect(listRow(page, name)).toContainText(CLOSED);
      await expect(listRow(page, name)).toHaveAccessibleName(new RegExp(CLOSED));
    }
    await expect(listRow(page, /^Port Perry/)).not.toContainText(CLOSED);
    // Markers exist only after MapLibre's load event. On software WebGL with 4 parallel workers that has
    // occasionally taken over 15 s (seen twice in ~150 runs; the list was already correct), so wait longer.
    await expect(mapMarker(page, /^Belwood Lake boat launch, /)).toHaveAccessibleName(new RegExp(CLOSED), { timeout: 45_000 });

    await listRow(page, /^Belwood Lake/).click();
    const briefing = sheet(page).getByRole('article', { name: /^Trip briefing: Belwood Lake/ });
    await expect(briefing.locator('.verdict__flag')).toHaveText(CLOSED);
    await briefing.getByRole('button', { name: 'Start expedition' }).click();
    const confirm = page.getByRole('dialog', { name: CLOSED });
    await expect(confirm).toContainText('open to day visitors from dawn to dusk'); // the site's own access note
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Belwood Lake boat launch' })).toHaveCount(0);

    await briefing.getByRole('button', { name: 'Start expedition' }).click();
    await confirm.getByRole('button', { name: 'Start anyway' }).click();
    await expect(page.getByRole('dialog', { name: 'Belwood Lake boat launch' })).toBeVisible();
  });

  test('an open site starts an expedition without a confirmation, and permit sites read "Permit needed"', async ({ page }) => {
    await open(page, MAY);
    await grabber(page).press('ArrowUp');
    await sheet(page).getByRole('button', { name: /^Show all \d+$/ }).click();
    await expect(listRow(page, /^Bruce Peninsula National Park/)).toContainText('Permit needed');
    await listRow(page, /^Port Perry/).click();
    await sheet(page).getByRole('button', { name: 'Start expedition' }).click();
    await expect(page.getByRole('dialog', { name: /^Port Perry/ })).toBeVisible();
    await expect(page.getByRole('dialog', { name: CLOSED })).toBeHidden();
  });

  test('the verdict lists the engine caps instead of a blanket "switched off" line', async ({ page }) => {
    await open(page, MAY, { maxDriveMin: 180 });
    await grabber(page).press('ArrowUp');
    await sheet(page).getByRole('radio', { name: 'Closest' }).click();
    await sheet(page).getByRole('button', { name: /^Show all \d+$/ }).click(); // Burleigh Falls is 9th by distance
    await listRow(page, /^Burleigh Falls/).click();
    const caps = sheet(page).getByRole('list', { name: 'What limits this rating' });
    await expect(caps).toContainText('Long drive: forecast confidence is too low to recommend it more strongly');
    await expect(sheet(page).getByText('Higher ratings are switched off for now.')).toHaveCount(0);
  });

  test('the list shows the best 8 and a "Show all" that reveals every place counted in the summary', async ({ page }) => {
    await open(page, RECORDED);
    const total = Number(/(\d+) places listed below/.exec(await collapsed(page).innerText())?.[1]);
    expect(total).toBeGreaterThan(8);
    await grabber(page).press('ArrowUp');
    await expect(sheet(page).locator('.dest__row')).toHaveCount(8);
    await sheet(page).getByRole('button', { name: `Show all ${total}` }).click();
    await expect(sheet(page).locator('.dest__row')).toHaveCount(total);
  });

  test('Strong and Exceptional are switched off in the highlight picker; Promising is the default', async ({ page }) => {
    await open(page, RECORDED, { defaults: true });
    await page.getByRole('button', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    const select = prefs.getByRole('combobox', { name: 'Minimum state' });
    await expect(select).toHaveValue('promising');
    for (const s of ['strong', 'exceptional']) {
      const opt = select.locator(`option[value="${s}"]`);
      await expect(opt).toBeDisabled();
      await expect(opt).toContainText('(switched off until Phase 3)');
    }
    await expect(prefs).toContainText('Minimum drive-adjusted chance');
  });

  test('replays: the pill shows the reference time as now, with no data age; hindsight activity is labelled', async ({ page }) => {
    await open(page, MAY);
    await expect(page.locator('.pill__detail')).toHaveText(/^Now: 5:00 PM May 10, 2024$/);
    await expect(page.locator('.pill')).not.toHaveAccessibleName(/updated|ago/);
    await mapMarker(page, /^Sunset Point Beach/).tap();
    await expect(sheet(page).getByRole('slider', { name: 'Timeline, scrub to read values' })).toHaveAttribute('aria-valuetext', /Observed activity \(hindsight\) Kp/);
  });
});
