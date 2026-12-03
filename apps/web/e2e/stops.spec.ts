// Candidate stops (Phase 4): dots from the 2° tiles in view at zoom >= 9, the tapped-dot card, the briefing's
// "Other stops near here", attribution, and no layout shift while tiles load. Tiles come from
// e2e/fixtures/candidates (helpers.ts isolate), never the pipeline's output. No fixed sleeps.
import { expect, test, type Page } from '@playwright/test';
import { MAY, TOP, expectSheetTop, grabber, isolate, seed, sheet } from './helpers.ts';

type MapHook = {
  jumpTo(o: { center: [number, number]; zoom: number }): void;
  isMoving(): boolean;
  loaded(): boolean;
  getZoom(): number;
  queryRenderedFeatures(o: { layers: string[] }): { properties: { id: string } }[];
  project(p: [number, number]): { x: number; y: number };
};
declare global {
  interface Window { __auroraMap?: MapHook }
}

const mapRegion = (page: Page) => page.getByRole('region', { name: /^Map of home/ });
const stopsSection = (page: Page) => sheet(page).getByRole('region', { name: 'Other stops near here' });
const box = async (page: Page, sel: string) => page.locator(sel).first().boundingBox();

/** Tile files the page asked for (index.json aside). */
function tileRequests(page: Page): string[] {
  const files: string[] = [];
  page.on('request', (r) => {
    const m = /\/data\/candidates\/([^/?]+)$/.exec(new URL(r.url()).pathname);
    if (m && m[1] !== 'index.json') files.push(m[1]!);
  });
  return files;
}

async function open(page: Page) {
  await isolate(page);
  await seed(page, MAY);
  await page.goto('/');
  // Site markers exist once the map is ready; then wait for the opening camera move to finish.
  await expect.poll(() => mapRegion(page).getByRole('button').count()).toBeGreaterThan(5);
  await page.waitForFunction(() => !!window.__auroraMap && window.__auroraMap.loaded() && !window.__auroraMap.isMoving());
}

async function moveMap(page: Page, center: [number, number], zoom: number) {
  await page.evaluate(([c, z]) => window.__auroraMap!.jumpTo({ center: c, zoom: z }), [center, zoom] as const);
  await page.waitForFunction(() => !window.__auroraMap!.isMoving() && window.__auroraMap!.loaded());
}

const renderedDots = (page: Page) =>
  page.evaluate(() => window.__auroraMap!.queryRenderedFeatures({ layers: ['cand-dots'] }).map((f) => f.properties.id).sort());

test('dots appear only at zoom 9 and up, and only from the tiles in view', async ({ page }) => {
  const asked = tileRequests(page);
  await open(page);
  expect(await page.evaluate(() => window.__auroraMap!.getZoom())).toBeLessThan(9);
  expect(asked).toEqual([]); // nothing loaded at the opening zoom
  expect(await renderedDots(page)).toEqual([]);

  const attribBefore = await box(page, '.maplibregl-ctrl-attrib');
  const pillBefore = await box(page, '.pill');
  await moveMap(page, [-79.45, 44.6], 9.5); // well inside tile 44_-80
  await expect.poll(() => renderedDots(page)).toEqual(['way/9101', 'way/9102']);
  expect(asked).toEqual(['44_-80.json']);
  // Nothing on screen moved when the tile arrived.
  expect(await box(page, '.maplibregl-ctrl-attrib')).toEqual(attribBefore);
  expect(await box(page, '.pill')).toEqual(pillBefore);

  await moveMap(page, [-79.45, 44.6], 8.5);
  await expect.poll(() => renderedDots(page)).toEqual([]);
  expect(asked).toEqual(['44_-80.json']); // zooming out loads nothing more, and 42_-80 was never in view
});

test('tapping a dot shows the stop card: label, reason, area, the site whose forecast it uses, OSM link', async ({ page }) => {
  await open(page);
  await moveMap(page, [-79.45, 44.6], 11);
  await expect.poll(() => renderedDots(page)).toContain('way/9101');
  const canvas = (await page.locator('.maplibregl-canvas').boundingBox())!;
  const pt = await page.evaluate(() => window.__auroraMap!.project([-79.45, 44.6]));
  await page.touchscreen.tap(canvas.x + pt.x, canvas.y + pt.y);

  const card = page.getByRole('complementary', { name: 'Mapped stop: Fixture Bay Parking' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Mapped stop · not rated on its own');
  await expect(card).toContainText('Public parking, hours unknown');
  await expect(card).toContainText('In Fixture Conservation Area');
  await expect(card).toContainText('Uses the forecast for Couchiching Beach Park, Orillia (4 km away).');
  await expect(card).toContainText('Darkness not yet measured.');
  await expect(card.getByRole('link', { name: 'Open in OpenStreetMap' })).toHaveAttribute('href', 'https://www.openstreetmap.org/way/9101');
  await expect(card).not.toContainText(/recommend/i);
  // Fixed size, whatever the text.
  expect((await card.boundingBox())!.height).toBe(280);

  await card.getByRole('button', { name: 'Close stop details' }).click();
  await expect(card).toBeHidden();
});

/**
 * Opens a site's briefing at Full with its candidate tiles held, measures the loading skeleton, then lets the
 * tiles through and checks that the section and the heading below it have not moved.
 */
async function briefingStopsLoadWithoutShift(page: Page, site: RegExp, rowCount: number) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await isolate(page);
  await page.route('**/data/candidates/44_-8*.json', async (route) => {
    await held;
    await route.fallback(); // on to isolate()'s fixture handler
  });
  await seed(page, MAY);
  await page.goto('/');
  // From the destination list (markers can overlap at the opening zoom).
  await expect(sheet(page).locator('.sheet__header .collapsed')).not.toHaveAttribute('aria-busy', 'true');
  await grabber(page).press('ArrowUp');
  await sheet(page).locator('.dest__row').filter({ hasText: site }).click();
  await expect(sheet(page).getByRole('article', { name: /^Trip briefing: / })).toBeVisible();
  await grabber(page).press('ArrowUp');
  await expectSheetTop(page, TOP.full);

  const section = stopsSection(page);
  await section.scrollIntoViewIfNeeded();
  await expect(section.locator('[aria-busy="true"] .stop--skel')).toHaveCount(5);
  const sources = sheet(page).getByRole('heading', { name: 'Sources & freshness' });
  const before = { section: await section.boundingBox(), sources: await sources.boundingBox() };

  release();
  const rows = section.locator('.stop:not(.stop--skel)');
  await expect(rows).toHaveCount(rowCount);
  expect({ section: await section.boundingBox(), sources: await sources.boundingBox() }).toEqual(before);
  return { section, rows };
}

test('a site with fewer than 5 stops keeps the same reserved height when its tiles load', async ({ page }) => {
  const { rows } = await briefingStopsLoadWithoutShift(page, /^Couchiching Beach Park/, 2);
  await expect(rows.first()).toContainText('Fixture Bay Parking');
});

test('"Other stops near here" never lists a likely-closed stop first; no layout shift while its tiles load', async ({ page }) => {
  const { section, rows } = await briefingStopsLoadWithoutShift(page, /^Sunset Point Beach/, 5);

  // Rank 1 is likely closed: it is not first, and not in the top 5 at all.
  await expect(rows.first()).toContainText('Fixture Harbour Launch');
  await expect(rows.first()).not.toContainText(/closed/i);
  await expect(section).not.toContainText('likely closed at night');
  await expect(rows.nth(1)).toHaveClass(/stop--muted/); // access unknown: greyed, still listed in rank order

  await section.getByRole('button', { name: 'Show all 7' }).click();
  await expect(rows).toHaveCount(7);
  // The closed and permit stops come last, each in rank order (rank 1, then rank 6).
  const closed = rows.nth(5);
  await expect(closed).toContainText('Unnamed parking');
  await expect(closed).toContainText('Check park rules · likely closed at night');
  await expect(closed).toHaveClass(/stop--muted/);
  await expect(closed.getByRole('link', { name: 'Unnamed parking in OpenStreetMap' })).toHaveAttribute('href', 'https://www.openstreetmap.org/way/9001');
  await expect(rows.nth(6)).toContainText('Permit required');
  await expectSheetTop(page, TOP.full); // "Show all" grows the list inside the sheet's scroll, not the sheet
  await expect(sheet(page).getByText('Darkness not yet measured.', { exact: true })).toBeVisible(); // At the site
});

test('attribution: OSM, ODbL and OGL on the map; the full statements under About & data', async ({ page }) => {
  await open(page);
  const attrib = page.locator('.maplibregl-ctrl-attrib');
  await expect(attrib).toContainText('© OpenStreetMap contributors');
  await expect(attrib).toContainText('Stops: ODbL');
  await expect(attrib).toContainText('OGL – Canada and OGL – Ontario');
  await expect(attrib.getByRole('link', { name: '© OpenStreetMap contributors' })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');

  await page.locator('.pill').click();
  const dialog = page.getByRole('dialog', { name: 'Data source' });
  const about = dialog.getByRole('region', { name: 'About & data: map and stops' });
  await expect(about).toContainText('© OpenStreetMap contributors');
  await expect(about).toContainText('Fixture licence: candidate stops © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.');
  await expect(about).toContainText('Fixture: contains information licensed under the Open Government Licence - Canada.');
  await expect(about).toContainText('Fixture: contains information licensed under the Open Government Licence - Ontario.');
  await expect(about).toContainText('Stop data version cand-fixture-1. Darkness not yet measured for any stop.');
});
