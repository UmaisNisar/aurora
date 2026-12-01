import type { Snapshot } from '@aurora/bundle';
import type { Bundle } from '@aurora/core';

/**
 * What "Live · data from <time>" shows: the OLDEST retrievedAt among the live inputs the bundle actually
 * uses (space weather and cloud forecasts), so one stale input is never hidden behind fresh ones.
 * Climatology is a daily baseline, not a live input, and is left out (as are sites and other static data).
 */
export function liveDataFrom(bundle: Bundle): string | null {
  let oldest: string | null = null;
  for (const p of bundle.provenance) {
    if (p.origin !== 'live' || p.component === 'climatology' || p.retrievedAt === null) continue;
    if (oldest === null || Date.parse(p.retrievedAt) < Date.parse(oldest)) oldest = p.retrievedAt;
  }
  return oldest;
}

/** The newest `retrievedAt` across every snapshot entry, or null when there are none. */
export function newestRetrievedAt(snapshots: readonly Snapshot[]): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const s of snapshots) {
    for (const e of s.entries) {
      const ms = Date.parse(e.retrievedAt);
      if (ms > bestMs) {
        bestMs = ms;
        best = e.retrievedAt;
      }
    }
  }
  return best;
}

/**
 * The engine's "now" for live data: max(device clock, newest retrievedAt).
 * A phone whose clock runs behind the server would otherwise see data "from the future" and could
 * misjudge a fresh input as not yet valid or a window as not yet open. Data can never be newer than
 * the moment it was fetched, so the newest retrievedAt is a floor for the real time. A clock running
 * ahead is left alone: it only makes data look older, which errs on the honest side.
 */
export function liveNowMs(deviceNowMs: number, newestIso: string | null): number {
  const newest = newestIso === null ? NaN : Date.parse(newestIso);
  return Number.isNaN(newest) ? deviceNowMs : Math.max(deviceNowMs, newest);
}
