import { useEffect, useMemo, useState } from 'react';
import type { SectionId } from '@aurora/bundle';
import type { Bundle } from '@aurora/core';
import { liveDataFrom, liveNowMs } from './now.ts';
import type { LiveMessage, RefreshRequest } from './protocol.ts';
import { dueSections, neverChecked, SECTIONS, TICK_MS } from './schedule.ts';

export type LiveState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'unavailable'; message: string }
  | {
    status: 'ready';
    bundle: Bundle;
    /** Oldest retrievedAt of the live space/sky inputs used: what "data from <time>" shows (now.ts). */
    dataFrom: string | null;
    /** The engine's now: max(device clock, newest retrievedAt), advanced every TICK_MS. See now.ts. */
    engineNowMs: number;
    /** Space or sky failed its last refresh (error, 5xx, network or a cached copy): see sync.ts. */
    notUpdating: boolean;
  };

export const UNREACHABLE = "Couldn't reach the Aurora server, and this phone has no saved live data. Showing recorded data instead.";
export const NOT_READY = 'The Aurora server has no live data yet. Showing recorded data instead.';

type Held = { bundle: Bundle; newest: string | null; dataFrom: string | null; notUpdating: boolean };

/**
 * Live mode on the main thread: owns the build worker, asks it to revalidate on a schedule while the
 * page is visible, and ticks the engine clock every minute so ages and states advance without new data.
 * Inactive (another source chosen, or live gave up) means no worker, no timers and no requests.
 * Once live is unavailable it stays so until `attempt` changes (the user picks Live again): switching
 * the screen to live under the user would move everything they are looking at.
 */
export function useLive(active: boolean, attempt: number): LiveState {
  const [held, setHeld] = useState<Held | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [deviceNow, setDeviceNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setFailed(null);
    const worker = new Worker(new URL('./live.worker.ts', import.meta.url), { type: 'module' });
    const last = neverChecked();
    let gaveUp = false;
    let hasBundle = false;
    const send = (sections: SectionId[]) => {
      if (gaveUp || sections.length === 0) return;
      const now = Date.now();
      for (const s of sections) last[s] = now;
      worker.postMessage({ type: 'refresh', sections, deviceNowMs: now } satisfies RefreshRequest);
    };
    worker.onmessage = (e: MessageEvent<LiveMessage>) => {
      const m = e.data;
      if (m.type === 'bundle') {
        hasBundle = true;
        if (import.meta.env.DEV) console.info(`live bundle built in ${m.buildMs.toFixed(0)} ms`);
        (globalThis as { __auroraLiveBuildMs?: number[] }).__auroraLiveBuildMs?.push(m.buildMs); // e2e perf probe
        setDeviceNow(Date.now());
        setHeld({ bundle: m.bundle, newest: m.newestRetrievedAt, dataFrom: liveDataFrom(m.bundle), notUpdating: m.notUpdating });
      } else if (m.type === 'unchanged') {
        setHeld((h) => (h && h.notUpdating !== m.notUpdating ? { ...h, notUpdating: m.notUpdating } : h));
      } else if (!hasBundle) {
        if (m.type === 'error') console.warn(`live: ${m.reason}`);
        gaveUp = true;
        setFailed(m.type === 'unavailable' && m.empty ? NOT_READY : UNREACHABLE);
      } else if (m.type === 'error') {
        console.warn(`live: ${m.reason}; keeping the last good bundle`);
      } else {
        // Every section vanished from the server and nothing is cached: keep what is on screen, marked as not updating.
        setHeld((h) => (h ? { ...h, notUpdating: true } : h));
      }
    };
    send([...SECTIONS]);
    const visible = () => document.visibilityState === 'visible';
    const tick = window.setInterval(() => {
      setDeviceNow(Date.now());
      send(dueSections(last, Date.now(), visible()));
    }, TICK_MS);
    const onVisibility = () => {
      if (!visible()) return;
      setDeviceNow(Date.now());
      send([...SECTIONS]);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisibility);
      worker.terminate();
      setHeld(null);
    };
  }, [active, attempt]);

  // One object per change, so the evaluation and the map only redo work when something moved.
  return useMemo<LiveState>(() => {
    if (!active) return { status: 'off' };
    if (failed) return { status: 'unavailable', message: failed };
    if (!held) return { status: 'loading' };
    return { status: 'ready', bundle: held.bundle, dataFrom: held.dataFrom, notUpdating: held.notUpdating, engineNowMs: liveNowMs(deviceNow, held.newest) };
  }, [active, failed, held, deviceNow]);
}
