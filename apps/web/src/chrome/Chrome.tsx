import { useId, useState, type ReactNode } from 'react';
import type { BundleMode } from '@aurora/core';
import { formatAge } from '../lib/format.ts';
import { APP_STATE_META, type ShellState } from '../lib/states.ts';
import './chrome.css';

const MODE_LABEL: Record<BundleMode, string> = { live: 'Live', recorded: 'Recorded data', replay: 'Replay' };

export interface StatusPillProps {
  state: ShellState;
  ageMinutes: number | null;
  mode: BundleMode | null;
  stale: boolean;
  /** Replaces the age line, e.g. "Replay · as of 5:00 PM May 10, 2024" for non-live data. */
  detail?: string;
  onClick?: () => void;
}

/** Top-left: app state, data age and mode. Fixed size; text truncates instead of resizing. */
export function StatusPill({ state, ageMinutes, mode, stale, detail: detailOverride, onClick }: StatusPillProps) {
  const meta = APP_STATE_META[state];
  const detail = detailOverride ?? (mode ? `${MODE_LABEL[mode]} · updated ${formatAge(ageMinutes)}` : 'Nothing loaded');
  const className = `pill glass chrome${stale ? ' pill--stale' : ''}${meta.pulse && !stale ? ' pill--pulse' : ''}`;
  const label = `${meta.label}. ${detail}${stale ? '. Not current.' : ''}`;
  const inner = (
    <>
      <span className="pill__dot" style={{ background: stale ? 'var(--signal-amber)' : meta.color }} aria-hidden="true" />
      <span className="pill__text" aria-hidden="true">
        <span className="pill__state">{stale ? 'Not current' : meta.label}</span>
        <span className="pill__detail num">{detail}</span>
      </span>
    </>
  );
  // A button only when it opens something (the data-source picker).
  return onClick ? (
    <button type="button" className={className} onClick={onClick} aria-label={label}>{inner}</button>
  ) : (
    <div className={className} role="status" aria-label={label}>{inner}</div>
  );
}

export function RoundButton(props: { label: string; onClick?: () => void; disabled?: boolean; pressed?: boolean; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      className={`round glass chrome ${props.className ?? ''}`}
      aria-label={props.label}
      aria-pressed={props.pressed}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** Always shown for recorded/replay data. Not dismissible, fixed height. Tapping it opens the data picker. */
export function ModeBanner({ mode, label, onClick }: { mode: BundleMode; label: string; onClick?: () => void }) {
  if (mode === 'live') return null;
  const inner = (
    <>
      <span className="banner__tag">{mode === 'replay' ? 'REPLAY' : 'RECORDED'}</span>
      <span className="banner__text">{label}</span>
      {onClick && <span className="banner__more" aria-hidden="true">›</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="banner glass chrome" onClick={onClick} aria-label={`${label}. Change data source`}>{inner}</button>
  ) : (
    <div className="banner glass chrome" role="note">{inner}</div>
  );
}

export interface LayerToggles {
  driveRing: boolean;
}

/** Layers + Locate, stacked above the collapsed sheet. */
export function MapButtons(props: { layers: LayerToggles; onLayersChange: (l: LayerToggles) => void; onLocate: () => void; canLocate: boolean; hidden: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className={`mapbtns${props.hidden ? ' mapbtns--hidden' : ''}`} inert={props.hidden}>
      {open && (
        <div id={panelId} className="layers glass chrome" role="group" aria-label="Map layers">
          <label className="layers__row">
            <input type="checkbox" checked={props.layers.driveRing} onChange={(e) => props.onLayersChange({ driveRing: e.target.checked })} />
            Drive range <small>straight line</small>
          </label>
          {['Clouds at window', 'Light pollution', 'Aurora view line'].map((name) => (
            <label key={name} className="layers__row layers__row--off">
              <input type="checkbox" disabled /> {name} <small>{name === 'Light pollution' ? 'not yet measured' : 'not yet'}</small>
            </label>
          ))}
        </div>
      )}
      <div className="mapbtns__stack glass chrome">
        <button type="button" className="mapbtns__btn" aria-label="Map layers" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          <Icon d="M12 4 3 8.5l9 4.5 9-4.5L12 4Zm-9 8 9 4.5 9-4.5M3 15.5 12 20l9-4.5" />
        </button>
        <button type="button" className="mapbtns__btn" aria-label="Recentre on start point" disabled={!props.canLocate} onClick={props.onLocate}>
          <Icon d="M20 4 4 11l7 2 2 7 7-16Z" />
        </button>
      </div>
    </div>
  );
}

export function Icon({ d }: { d: string }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export const ICON_PREFS = 'M4 7h10m4 0h2M4 17h4m4 0h8M16 5v4M10 15v4';
