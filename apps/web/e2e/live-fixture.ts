// Section snapshots made from the committed recorded capture (data/raw/recorded-20261130T0300Z), exactly
// as the server would store them. Shared by the live unit tests and the e2e /v1 mock, so neither needs
// the network or the git-ignored data/live folder.
import { readFileSync } from 'node:fs';
import { encodeSnapshot } from '../../../packages/bundle/src/snapshot-codec.ts';
import { sectionIdsFor, type SectionId } from '../../../packages/bundle/src/snapshot.ts';
import type { SiteCatalog } from '../../../packages/bundle/src/build.ts';

type Section = SectionId;
const CAPTURE = new URL('../../../data/raw/recorded-20261130T0300Z/', import.meta.url);
/**
 * The catalog the capture was made for: the frozen 31 seed sites. Tests serve it as sites.json instead of the live
 * catalog (data/sites/forecast-sites.json), whose points the capture does not cover.
 */
export function captureCatalog(): SiteCatalog {
  const seed = JSON.parse(readFileSync(new URL('../../../data/sites/seed-sites.json', import.meta.url), 'utf8')) as Pick<SiteCatalog, 'generatedAt' | 'sites'>;
  return { generatedAt: seed.generatedAt, osm: null, sites: seed.sites };
}
/** The sections of that catalog: one point shard, the six ids from before sharding. */
export const CAPTURE_SECTIONS = sectionIdsFor(31);

/** Newest retrievedAt in the capture (om-clim-era5-2025). */
export const CAPTURE_NEWEST = '2026-11-30T03:01:26Z';

const SECTION_OF: [RegExp, Section][] = [
  [/^(swpc-(kp-forecast|3day|alerts)|gfz-(kp-ensemble|hp30-recent))$/, 'space'],
  // Only what the Worker's sky section requests (requests.ts OM_META_DATASETS): the capture's GEM GDPS meta is
  // unused, git-ignored and absent from a fresh clone.
  [/^om-(meta-(?!ecmwf_ifs025_ensemble$|cmc_gem_gdps$)|forecast$)/, 'sky'],
  [/^om-(meta-ecmwf_ifs025_ensemble|ensemble)$/, 'ens'],
  // The capture's ERA5 years, oldest first, as the server's clim1–clim3.
  [/^om-clim-era5-2023$/, 'clim1'],
  [/^om-clim-era5-2024$/, 'clim2'],
  [/^om-clim-era5-2025$/, 'clim3'],
];

interface ManifestEntry { key: string; file: string; url: string; requestBody: string | null; retrievedAt: string; status: number; headers: Record<string, string> }

const sectionEntries = (section: Section) =>
  (JSON.parse(readFileSync(new URL('manifest.json', CAPTURE), 'utf8')) as { entries: ManifestEntry[] }).entries
    .filter((e) => SECTION_OF.find(([re]) => re.test(e.key))?.[1] === section);

/** The legacy (plain JSON) form: the in-memory snapshot, bodies as text. */
export function captureSnapshot(section: Section, fetchedAt = CAPTURE_NEWEST) {
  return {
    schema: 1 as const,
    section,
    fetchedAt,
    entries: sectionEntries(section).map(({ file, ...e }) => ({ ...e, body: readFileSync(new URL(file, CAPTURE), 'utf8') })),
    failures: [] as { key: string; reason: string; at: string }[],
  };
}

/** The framed form the Worker stores and serves (text/plain), bodies as the captured files' exact bytes. */
export function captureFramed(section: Section, fetchedAt = CAPTURE_NEWEST): Uint8Array {
  const entries = sectionEntries(section).map(({ file, ...e }) => ({ ...e, body: new Uint8Array(readFileSync(new URL(file, CAPTURE))) }));
  return encodeSnapshot({ section, fetchedAt, entries, failures: [] });
}
