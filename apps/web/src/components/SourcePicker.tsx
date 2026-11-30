import { useEffect, useId, useRef } from 'react';
import type { BundleIndexEntry } from '../state/source.ts';

export interface SourcePickerProps {
  open: boolean;
  onClose: () => void;
  index: readonly BundleIndexEntry[];
  selectedFile: string | null;
  onSelect: (file: string) => void;
  /** The loaded bundle's disclosure lines (what is real, recorded, reconstructed or missing). */
  disclosure: readonly string[] | null;
}

/** A sheet (not a tab) reached from the status pill or the mode banner. Same shell as Preferences. */
export function SourcePicker({ open, onClose, index, selectedFile, onSelect, disclosure }: SourcePickerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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
          <h3>Nothing here is live</h3>
          <p className="prefs__note">Live forecasts arrive in a later phase. Choose recorded data or the replay of a past night. The app clock is set to the moment each one represents.</p>
          <div className="srcs" role="radiogroup" aria-label="Data source">
            {index.length === 0 && <p className="block__empty">No data sources are available.</p>}
            {index.map((e) => (
              <button
                key={e.file}
                type="button"
                role="radio"
                aria-checked={e.file === selectedFile}
                className="src"
                onClick={() => onSelect(e.file)}
              >
                <span className="src__top">
                  <span className="src__tag">{e.mode === 'replay' ? 'REPLAY' : e.mode === 'recorded' ? 'RECORDED' : 'LIVE'}</span>
                  <span className="src__check" aria-hidden="true">{e.file === selectedFile ? '✓' : ''}</span>
                </span>
                <span className="src__label">{e.label}</span>
                <span className="src__summary">{e.summary}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="prefs__group">
          <h3>About the loaded data</h3>
          {disclosure ? disclosure.map((d, i) => <p key={i} className="disclosure">{d}</p>) : <p className="prefs__note">Loading…</p>}
        </section>
      </div>
    </dialog>
  );
}
