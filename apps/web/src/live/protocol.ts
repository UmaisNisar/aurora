import type { SectionId } from '@aurora/bundle';
import type { Bundle } from '@aurora/core';

/** Main thread → live worker. `deviceNowMs` comes from the page so one clock drives build and evaluation. */
export interface RefreshRequest {
  type: 'refresh';
  sections: SectionId[];
  deviceNowMs: number;
}

/** Live worker → main thread. */
export type LiveMessage =
  | { type: 'bundle'; bundle: Bundle; newestRetrievedAt: string | null; notUpdating: boolean; buildMs: number }
  | { type: 'unchanged'; notUpdating: boolean }
  /** No snapshot at all. `empty`: the server answered 404 for every section (it has fetched nothing yet). */
  | { type: 'unavailable'; notUpdating: boolean; empty: boolean }
  | { type: 'error'; reason: string };
