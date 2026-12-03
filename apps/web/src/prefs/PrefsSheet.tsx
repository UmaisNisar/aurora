import { useEffect, useId, useRef, useState } from 'react';
import { formatDuration } from '../lib/format.ts';
import { REC_STATE_META } from '../lib/states.ts';
import { DRIVE_PRESETS_MIN, isStateEnabled, LATEST_HOUR_CHOICES, MIN_STATE_CHOICES, PRESET_CITIES, WINDOW_PRESETS_MIN, type PrefsState } from './prefs.ts';
import { AlertsSettings, type Threshold } from '../alerts/AlertsSettings.tsx';
import type { AlertSettings } from '../alerts/alerts.ts';
import './prefs.css';

export interface PrefsSheetProps {
  open: boolean;
  prefs: PrefsState;
  onChange: (p: PrefsState) => void;
  onClose: () => void;
  /** Closes the sheet and lets the user tap the map to set the start point. */
  onDropPin: () => void;
  /** Status of the opt-in road drive times (live/driveTimes.ts). */
  driveNote: string;
  alerts: AlertSettings;
  onAlertsChange: (a: AlertSettings) => void;
  threshold: Threshold;
}

function Seg<T extends string | number>({ label, options, value, onPick, format }: { label: string; options: readonly T[]; value: T | null; onPick: (v: T) => void; format: (v: T) => string }) {
  return (
    <div className="seg prefs__seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o)} type="button" role="radio" aria-checked={value === o} className="seg__btn" onClick={() => onPick(o)}>
          {format(o)}
        </button>
      ))}
    </div>
  );
}

const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;

export function PrefsSheet({ open, prefs, onChange, onClose, onDropPin, driveNote, alerts, onAlertsChange, threshold }: PrefsSheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [geoMsg, setGeoMsg] = useState('');
  const set = (patch: Partial<PrefsState>) => onChange({ ...prefs, ...patch });
  const isPresetDrive = (DRIVE_PRESETS_MIN as readonly number[]).includes(prefs.maxDriveMin);
  const [custom, setCustom] = useState(!isPresetDrive);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const locate = () => {
    if (!('geolocation' in navigator)) {
      setGeoMsg('Location is not available in this browser. Pick a city or drop a pin.');
      return;
    }
    // Browsers only allow location on secure (https) pages. A phone testing the dev server over
    // local Wi-Fi (http://192.168.x.x) is not one, so say that instead of a misleading "denied".
    if (!window.isSecureContext) {
      setGeoMsg('Location needs a secure (https) connection, and this test server is plain http. Pick a city or drop a pin.');
      return;
    }
    setGeoMsg('Locating…');
    // One-time read from a tap. The value is kept on this device only; nothing is looked up online.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoMsg('');
        set({ origin: { lat: pos.coords.latitude, lon: pos.coords.longitude }, originLabel: 'My location' });
      },
      (err) => setGeoMsg(err.code === err.PERMISSION_DENIED ? 'Location permission denied. Pick a city or drop a pin.' : 'Could not get your location. Pick a city or drop a pin.'),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 0 },
    );
  };

  const presetId = PRESET_CITIES.find((c) => c.label === prefs.originLabel)?.id ?? '';

  return (
    <dialog ref={ref} className="prefs glass" aria-labelledby={titleId} onClose={onClose}>
      <header className="prefs__head chrome">
        <h2 id={titleId}>Preferences</h2>
        <button type="button" className="prefs__done" onClick={onClose}>Done</button>
      </header>
      <div className="prefs__body">
        <section className="prefs__group">
          <h3>Start point</h3>
          <p className="prefs__value">{prefs.originLabel ?? 'Not set'}</p>
          <label className="prefs__field">
            <span>City</span>
            <select value={presetId} onChange={(e) => {
              const c = PRESET_CITIES.find((x) => x.id === e.target.value);
              if (c) set({ origin: c.origin, originLabel: c.label });
            }}>
              <option value="" disabled>Choose a city…</option>
              {PRESET_CITIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
          <div className="prefs__btns">
            <button type="button" className="btn" onClick={locate}>Use my location</button>
            <button type="button" className="btn" onClick={onDropPin}>Drop a pin</button>
          </div>
          <p className="prefs__msg" role="status">{geoMsg}</p>
          {/* Fixed text (not toggled with the switch), so the sheet never shifts when it changes. */}
          <p className="prefs__note">Your start point stays on this device and is never sent anywhere. Only road drive times, if you turn them on, send a rounded area instead.</p>
          <label className="prefs__check">
            <input type="checkbox" checked={prefs.roadDriveTimes} onChange={(e) => set({ roadDriveTimes: e.target.checked })} />
            Road drive times
          </label>
          <p className="prefs__note">Sends a rounded area of about 5 km (never your exact location) to Aurora's server to get road drive times. Off: straight-line estimates.</p>
          <p className="prefs__msg prefs__msg--two" role="status">{driveNote}</p>
        </section>

        <section className="prefs__group">
          <h3>Maximum drive</h3>
          <Seg
            label="Maximum drive"
            options={[...DRIVE_PRESETS_MIN, -1]}
            value={custom ? -1 : prefs.maxDriveMin}
            format={(v) => (v === -1 ? 'Custom' : `${v / 60} h`)}
            onPick={(v) => {
              setCustom(v === -1);
              if (v !== -1) set({ maxDriveMin: v });
            }}
          />
          <label className="prefs__field">
            <span className="num">Exact: {formatDuration(prefs.maxDriveMin)}</span>
            <input type="range" min={30} max={480} step={15} disabled={!custom} value={prefs.maxDriveMin} onChange={(e) => set({ maxDriveMin: Number(e.target.value) })} />
          </label>
        </section>

        <section className="prefs__group">
          <h3>Minimum viewing window</h3>
          <Seg label="Minimum viewing window" options={WINDOW_PRESETS_MIN} value={prefs.minWindowMin} format={(v) => `${v} min`} onPick={(v) => set({ minWindowMin: v })} />
        </section>

        <section className="prefs__group">
          <h3>Highlight from</h3>
          <label className="prefs__field">
            <span>Minimum state</span>
            <select value={prefs.minState} onChange={(e) => set({ minState: MIN_STATE_CHOICES.find((s) => s === e.target.value && isStateEnabled(s)) ?? prefs.minState })}>
              {MIN_STATE_CHOICES.map((s) => (
                <option key={s} value={s} disabled={!isStateEnabled(s)}>
                  {REC_STATE_META[s].label}{isStateEnabled(s) ? '' : ' (switched off until Phase 3)'}
                </option>
              ))}
            </select>
          </label>
          <label className="prefs__check">
            <input type="checkbox" checked={prefs.minPct !== null} onChange={(e) => set({ minPct: e.target.checked ? 0.3 : null })} />
            Also require a minimum drive-adjusted chance
          </label>
          <label className="prefs__field">
            <span className="num">Minimum drive-adjusted chance: {prefs.minPct === null ? 'off' : `${Math.round(prefs.minPct * 100)}%`}</span>
            <input type="range" min={5} max={95} step={5} disabled={prefs.minPct === null} value={Math.round((prefs.minPct ?? 0.3) * 100)} onChange={(e) => set({ minPct: Number(e.target.value) / 100 })} />
          </label>
          <p className="prefs__note">Compared with the drive-adjusted chance, which slides toward the low end of the range on longer drives. It is experimental and uncalibrated, and high values are rarely reached in Ontario.</p>
        </section>

        <section className="prefs__group">
          <h3>Stay out until</h3>
          <label className="prefs__field">
            <span>Latest hour</span>
            <select value={prefs.latestLocalHour ?? ''} onChange={(e) => set({ latestLocalHour: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">End of darkness</option>
              {LATEST_HOUR_CHOICES.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
          </label>
        </section>

        <AlertsSettings open={open} settings={alerts} onChange={onAlertsChange} threshold={threshold} maxDriveMin={prefs.maxDriveMin} timeZone={prefs.timeZone} />
      </div>
    </dialog>
  );
}
