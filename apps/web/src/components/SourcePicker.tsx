import { useEffect, useId, useRef } from 'react';
import type { LiveState } from '../live/useLive.ts';
import { statusLines, useServiceStatus } from '../live/status.ts';
import { formatTime } from '../lib/format.ts';
import { LIVE_CHOICE, type BundleIndexEntry } from '../state/source.ts';
import { attributionText } from '../candidates/candidates.ts';
import type { IndexState } from '../candidates/useCandidates.ts';

export interface SourcePickerProps {
  open: boolean;
  onClose: () => void;
  index: readonly BundleIndexEntry[];
  /** LIVE_CHOICE or the file shown. */
  selectedKey: string | null;
  onSelect: (key: string) => void;
  live: LiveState;
  /** Why recorded data is shown instead of live, if it is. */
  liveFallback: string | null;
  timeZone: string;
  /** The loaded bundle's disclosure lines (what is real, recorded, reconstructed or missing). */
  disclosure: readonly string[] | null;
  /** The candidate-stop index: its licence and attribution statements are shown verbatim. */
  stopData: IndexState;
}

function liveSummary(live: LiveState, fallback: string | null, tz: string): string {
  if (fallback) return `${fallback} Tap to try again.`;
  if (live.status === 'ready') {
    const from = live.dataFrom ? formatTime(live.dataFrom, tz) : 'an unknown time';
    if (!live.notUpdating) return `Built on this phone from the Aurora server's latest data, from ${from}.`;
    return `${navigator.onLine === false ? 'Offline.' : "Can't reach the Aurora server."} Built on this phone from the last data saved here, from ${from}.`;
  }
  if (live.status === 'loading') return 'Getting the latest data from the Aurora server…';
  return "Built on this phone from the Aurora server's latest NOAA SWPC, GFZ and Open-Meteo data.";
}

/** A sheet (not a tab) reached from the status pill or the mode banner. Same shell as Preferences. */
export function SourcePicker({ open, onClose, index, selectedKey, onSelect, live, liveFallback, timeZone, disclosure, stopData }: SourcePickerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const liveShown = selectedKey === LIVE_CHOICE;
  // Fetched only when the panel opens on live data, never on a timer (server list-call budget).
  const status = useServiceStatus(open && liveShown);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} className="prefs glass" aria-labelledby={titleId} onClose={onClose}>
      <header className="prefs__head chrome">
        <h2 id={titleId}>Data source</h2>
        <button type="button" className="prefs__done" onClick={onClose}>Done</button>
      </header>
      <div className="prefs__body">
        <section className="prefs__group">
          <h3>Live or not live</h3>
          <p className="prefs__note">Live forecasts are built on this phone from data the Aurora server fetches. Recorded data and replays are not live: the app clock is set to the moment each one represents.</p>
          <div className="srcs" role="radiogroup" aria-label="Data source">
            <button type="button" role="radio" aria-checked={liveShown} className="src" onClick={() => onSelect(LIVE_CHOICE)}>
              <span className="src__top">
                <span className="src__tag">LIVE</span>
                <span className="src__check" aria-hidden="true">{liveShown ? '✓' : ''}</span>
              </span>
              <span className="src__label">Live forecast</span>
              <span className="src__summary">{liveSummary(live, liveFallback, timeZone)}</span>
            </button>
            {index.map((e) => (
              <button
                key={e.file}
                type="button"
                role="radio"
                aria-checked={e.file === selectedKey}
                className="src"
                onClick={() => onSelect(e.file)}
              >
                <span className="src__top">
                  <span className="src__tag">{e.mode === 'replay' ? 'REPLAY' : 'RECORDED'}</span>
                  <span className="src__check" aria-hidden="true">{e.file === selectedKey ? '✓' : ''}</span>
                </span>
                <span className="src__label">{e.label}</span>
                <span className="src__summary">{e.summary}</span>
              </button>
            ))}
          </div>
        </section>
        {liveShown && (
          <section className="prefs__group" aria-busy={status.status === 'loading'}>
            <h3>Aurora server</h3>
            {status.status === 'ready'
              ? statusLines(status.value, timeZone).map((l, i) => <p key={i} className="disclosure">{l}</p>)
              : <p className="prefs__note">{status.status === 'error' ? "Couldn't reach the Aurora server for its status." : 'Checking the server…'}</p>}
          </section>
        )}
        <section className="prefs__group">
          <h3>About the loaded data</h3>
          {disclosure ? disclosure.map((d, i) => <p key={i} className="disclosure">{d}</p>) : <p className="prefs__note">Loading…</p>}
        </section>
        <section className="prefs__group" aria-labelledby={`${titleId}-about`}>
          <h3 id={`${titleId}-about`}>About &amp; data: map and stops</h3>
          <p className="disclosure">
            Map data <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>.
            Map tiles: OpenFreeMap, © OpenMapTiles.
          </p>
          {stopData.status === 'ready' ? (
            <>
              <p className="disclosure">{attributionText(stopData.index.licence)}</p>
              {stopData.index.attribution.map((a, i) => <p key={i} className="disclosure">{attributionText(a)}</p>)}
              <p className="prefs__note">
                Stop data version {stopData.index.version}.
                {!stopData.index.darkness || /not yet measured/i.test(stopData.index.darkness) ? ' Darkness not yet measured for any stop.' : ` Darkness: ${stopData.index.darkness}.`}
              </p>
            </>
          ) : (
            <p className="prefs__note">{stopData.status === 'error' ? "Couldn't load the stop data notice." : 'Loading…'}</p>
          )}
        </section>
      </div>
    </dialog>
  );
}
