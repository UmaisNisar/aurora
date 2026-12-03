import { existsSync, readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { CAPTURE_SECTIONS, captureCatalog, captureFramed, captureSnapshot } from './live-fixture.ts';
import { SNAPSHOT_CONTENT_TYPE } from '../../../packages/bundle/src/snapshot-codec.ts';
import type { SectionId } from '../../../packages/bundle/src/snapshot.ts';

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
  // The Aurora API answers "unavailable" unless a test mocks it (mockLive), so live falls back to the
  // recorded entry. Only /v1 paths are routed, never the rest of the dev server.
  await page.route('**/v1/**', (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }));
  // The live path's catalog: the 31 seed sites the recorded capture covers, never the live catalog
  // (data/sites/forecast-sites.json), so live tests do not depend on what that file holds.
  const catalog = JSON.stringify(captureCatalog());
  await page.route('**/data/bundles/sites.json', (route) => route.fulfill({ status: 200, body: catalog, contentType: 'application/json' }));
  // Candidate stops: small hand-made tiles (e2e/fixtures/candidates), never the pipeline's output, so a rerun
  // of pipelines/destinations can't change what the tests see.
  await page.route('**/data/candidates/*', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    const file = new URL(name, candidateFixtures);
    return /^[\w.-]+\.json$/.test(name) && existsSync(file)
      ? route.fulfill({ status: 200, body: readFileSync(file), contentType: 'application/json' })
      : route.fulfill({ status: 404 });
  });
}

const candidateFixtures = new URL('./fixtures/candidates/', import.meta.url);

/**
 * Serves the recorded capture as the server's live snapshots (registered after isolate, so it wins): framed
 * as the Worker serves them, or in the legacy plain-JSON format the Worker stored before.
 */
export async function mockLive(page: Page, format: 'framed' | 'legacy' = 'framed'): Promise<void> {
  const bodies = new Map(CAPTURE_SECTIONS.map((s) => [s, format === 'framed' ? Buffer.from(captureFramed(s)) : JSON.stringify(captureSnapshot(s))]));
  const contentType = format === 'framed' ? SNAPSHOT_CONTENT_TYPE : 'application/json';
  await page.route('**/v1/snapshot/*', (route) => {
    const section = new URL(route.request().url()).pathname.split('/').pop() as SectionId;
    const body = bodies.get(section);
    return body ? route.fulfill({ status: 200, body, headers: { 'Content-Type': contentType, ETag: `"${section}-1"` } }) : route.fulfill({ status: 404 });
  });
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
