import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

export const RECORDED = 'recorded-20261130T0300Z.json';
export const MAY = 'replay-2024-05-10.json';
/** The Toronto preset (prefs.ts PRESET_CITIES), as the app stores it. */
export const TORONTO = { lat: 43.65, lon: -79.38 };

const bundlesDir = new URL('../../../data/bundles/', import.meta.url);
export const indexEntry = (file: string) =>
  (JSON.parse(readFileSync(new URL('index.json', bundlesDir), 'utf8')) as { file: string; label: string }[]).find((e) => e.file === file)!;
export const disclosure = (file: string) => (JSON.parse(readFileSync(new URL(file, bundlesDir), 'utf8')) as { disclosure: string[] }).disclosure;

/**
 * Hermetic page: only the local dev server is reachable (map tiles and fonts from openfreemap.org are
 * aborted, so the tests never depend on the network). The `request` event still fires for aborted
 * requests, so the privacy test sees everything the page tries to send.
 *
 * The glob matches https only. The dev server is plain http on localhost, so its requests (including
 * MapLibre's worker script) are not intercepted at all. A predicate that intercepts everything and
 * "continues" localhost occasionally failed the worker-script fetch under load, and the map then never
 * loaded.
 */
export async function isolate(page: Page): Promise<void> {
  await page.route('https://**', (route) => route.abort()); // the app's only external host is https
}

export interface SeedOptions {
  maxDriveMin?: number;
  /** Store only the start point, so every other preference is the app's real default. */
  defaults?: boolean;
}

/** Device storage as a returning user would have it: Toronto, 6 h drive, highlight from Promising. */
export async function seed(page: Page, source?: string, opts: SeedOptions = {}): Promise<void> {
  const prefs = opts.defaults
    ? { origin: TORONTO, originLabel: 'Toronto' }
    : { origin: TORONTO, originLabel: 'Toronto', maxDriveMin: opts.maxDriveMin ?? 360, minState: 'promising', minPct: null, minWindowMin: 45, earliestDeparture: null, latestLocalHour: null };
  await page.addInitScript(([p, src]) => {
    localStorage.setItem('aurora.prefs.v1', p);
    if (src) localStorage.setItem('aurora.source.v1', JSON.stringify(src));
  }, [JSON.stringify(prefs), source ?? ''] as const);
}

export const sheet = (page: Page) => page.getByRole('region', { name: "Tonight's answer" });
export const grabber = (page: Page) => page.getByRole('button', { name: /^Sheet, / });
export const banner = (page: Page) => page.getByRole('button', { name: /Change data source$/ });

/** Visible sheet top (px from the viewport top), once the spring has settled at `expected`. */
export async function expectSheetTop(page: Page, expected: number): Promise<void> {
  await expect.poll(async () => Math.round((await sheet(page).boundingBox())?.y ?? -1)).toBe(expected);
}

/** Viewport 852 px, no safe areas: Collapsed 152 px, Half 50% = 426 px, Full = 852 − 100 px top chrome. */
export const TOP = { collapsed: 852 - 152, half: 852 - 426, full: 100 } as const;
