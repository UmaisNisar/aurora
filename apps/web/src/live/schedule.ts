import { ALL_SECTION_IDS, sectionInfo, type SectionId } from '@aurora/bundle';

/**
 * Every section id any catalog can use. The page asks for all of them; the live worker keeps only the ones its
 * sites.json uses (sectionIdsFor), so the page never needs the catalog.
 */
export const SECTIONS: readonly SectionId[] = ALL_SECTION_IDS;

const BY_KIND = { space: 5 * 60_000, sky: 30 * 60_000, ens: 30 * 60_000, clim: 6 * 3_600_000 } as const;
/** How often each section is revalidated while the page is visible (every shard of a kind alike). The server refreshes space every 10 min. */
export const REVALIDATE_MS = Object.fromEntries(SECTIONS.map((s) => [s, BY_KIND[sectionInfo(s).kind]])) as Record<SectionId, number>;

/** Ages, states and countdowns are re-evaluated this often, without new data. */
export const TICK_MS = 60_000;

export type LastChecked = Record<SectionId, number | null>;
export const neverChecked = (): LastChecked => Object.fromEntries(SECTIONS.map((s) => [s, null])) as LastChecked;

/**
 * Sections due for a conditional request. Hidden pages fetch nothing (timers keep running in the
 * background on some browsers); the visibilitychange handler revalidates everything on return.
 */
export function dueSections(last: LastChecked, nowMs: number, visible: boolean): SectionId[] {
  if (!visible) return [];
  return SECTIONS.filter((s) => {
    const t = last[s];
    return t === null || nowMs - t >= REVALIDATE_MS[s];
  });
}
