import { SECTION_IDS, type SectionId } from '@aurora/bundle';

export const SECTIONS: readonly SectionId[] = SECTION_IDS;

const CLIM_MS = 6 * 3_600_000;
/** How often each section is revalidated while the page is visible. The server refreshes space every 10 min. */
export const REVALIDATE_MS: Record<SectionId, number> = { space: 5 * 60_000, sky: 30 * 60_000, ens: 30 * 60_000, clim1: CLIM_MS, clim2: CLIM_MS, clim3: CLIM_MS };

/** Ages, states and countdowns are re-evaluated this often, without new data. */
export const TICK_MS = 60_000;

export type LastChecked = Record<SectionId, number | null>;
export const neverChecked = (): LastChecked => ({ space: null, sky: null, ens: null, clim1: null, clim2: null, clim3: null });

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
