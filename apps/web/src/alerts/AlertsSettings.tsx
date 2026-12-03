import { useEffect, useState } from 'react';
import { formatDuration, formatTime } from '../lib/format.ts';
import {
  ApiError, deleteDevice, deviceStatus, keyBytes, kpWords, pushSupport, registerDevice, registration, sendTest, serverInfo, ServerFullError,
  syncAlerts, uploadReports, withDevice, type AlertSettings,
} from './alerts.ts';

export type Threshold = { kp: number; siteName: string } | { reason: string };

export interface AlertsSettingsProps {
  open: boolean;
  settings: AlertSettings;
  onChange: (s: AlertSettings) => void;
  threshold: Threshold;
  maxDriveMin: number;
  timeZone: string;
}

const CAPS = [1, 2, 3] as const;

/** The alerts group of the preferences sheet. Every status message has a fixed two-line slot, so nothing shifts. */
export function AlertsSettings({ open, settings, onChange, threshold, maxDriveMin, timeZone }: AlertsSettingsProps) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [codeRequired, setCodeRequired] = useState(false);
  const [code, setCode] = useState('');
  const device = settings.device;
  const alertsOn = settings.alertsOn && device !== null;
  const kp = 'kp' in threshold ? threshold.kp : null;

  // Whether this server wants a registration code before it registers a phone (only asked while there is no device).
  useEffect(() => {
    if (!open || device) return;
    let live = true;
    serverInfo().then((i) => live && setCodeRequired(i.codeRequired), () => undefined);
    return () => { live = false; };
  }, [open, device]);

  // Checked when the sheet opens (not on every settings change, so it never overwrites a fresh message).
  useEffect(() => {
    if (!open || !alertsOn) return;
    let live = true;
    withDevice(settings, onChange, deviceStatus).then(
      (s) => live && setStatus(s.lastCheckedAt
        ? `${s.healthy ? 'Alerts healthy' : 'Alerts not healthy'}, last checked ${formatTime(s.lastCheckedAt, timeZone)}`
        : 'Alerts on. The server has not checked yet.'),
      (e: unknown) => live && setStatus(e instanceof ApiError && e.status === 404 ? 'The server has no record of this phone. Turn alerts off, then on again.' : "Couldn't reach Aurora's server to check alerts."),
    );
    return () => { live = false; };
  }, [open]); // only on open: see above

  const run = async (task: () => Promise<string>) => {
    setBusy(true);
    try {
      setStatus(await task());
    } catch (e) {
      setStatus(e instanceof ServerFullError ? 'Alerts are full on this server right now. Try again later.'
        : e instanceof ApiError && e.status === 403 ? 'That registration code was not accepted. Check it and try again.'
        : e instanceof ApiError && e.status === 429 ? 'Limit reached for today. Try again tomorrow.' : "Couldn't reach Aurora's server. Nothing changed; try again.");
    } finally {
      setBusy(false);
    }
  };

  /** This phone's credentials, registering it first when it has none. */
  const ensureDevice = async (): Promise<AlertSettings> => {
    if (device) return settings;
    const registrationCode = codeRequired ? code.trim() : null;
    const next = { ...settings, device: await registerDevice(registrationCode), registrationCode };
    onChange(next); // saved at once, so the secret is never lost
    return next;
  };

  const turnOn = () => {
    const support = pushSupport();
    if (support === 'install-first') return setStatus('On iPhone, add Aurora to your Home Screen first, then open it from there.');
    if (support === 'unsupported') return setStatus('This browser cannot receive alerts.');
    if (kp === null) return setStatus('Alerts need a start point and live data to work out your threshold.');
    if (codeRequired && !device && !code.trim()) return setStatus('Enter the registration code first.');
    // The permission prompt must come straight from this tap (iOS), before anything else is awaited.
    const asked = Notification.requestPermission();
    void run(async () => {
      if ((await asked) !== 'granted') return 'Notifications are blocked. Allow them for Aurora in Settings.';
      const reg = await registration();
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes((await serverInfo()).key) }));
      const synced = await syncAlerts(await ensureDevice(), onChange, sub, kp, timeZone);
      // The server drops a device with no accepted push within 48 h: a first test alert proves this one.
      try {
        await withDevice(synced, onChange, sendTest);
        return 'Alerts on. A test alert is on its way; it keeps this phone registered.';
      } catch {
        return 'Alerts on, but the first test alert could not be sent. Send one below within 48 h, or the server forgets this phone.';
      }
    });
  };

  const update = (patch: Partial<AlertSettings>) => {
    const next = { ...settings, ...patch };
    onChange(next);
    // The server refuses an empty quiet-hours range; say so here instead of a generic "couldn't reach" error.
    if (next.quietHours && next.quietHours.start === next.quietHours.end) {
      setStatus('Quiet hours need different start and end times. Not saved yet.');
      return;
    }
    if (!next.alertsOn || !next.device || kp === null || pushSupport() !== 'ok') return;
    void run(async () => {
      const sub = await (await registration()).pushManager.getSubscription();
      if (!sub) return 'This phone lost its alert subscription. Turn alerts off, then on again.';
      await syncAlerts(next, onChange, sub, kp, timeZone);
      return 'Saved.';
    });
  };

  const removeAll = () => run(async () => {
    if (device) await deleteDevice(device);
    const reg = pushSupport() === 'ok' ? await registration(3_000).catch(() => null) : null;
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
    onChange({ ...settings, device: null, alertsOn: false, shareReports: false, lastSync: null });
    return 'Alerts off. The server record for this phone is deleted.';
  });

  // Sharing needs device credentials: turning it on registers the phone (no push subscription) when it has none.
  // Turning it off deletes that record only when alerts are off too.
  const setSharing = (on: boolean) => {
    if (on && codeRequired && !device && !code.trim()) return setStatus('Enter the registration code first.');
    void run(async () => {
      if (on) {
        const next = { ...(await ensureDevice()), shareReports: true };
        onChange(next);
        await uploadReports(next, onChange);
        return 'Sharing on.';
      }
      if (device && !alertsOn) await deleteDevice(device);
      onChange({ ...settings, shareReports: false, device: alertsOn ? device : null });
      return alertsOn ? 'Sharing off.' : 'Sharing off. The server record for this phone is deleted.';
    });
  };

  return (
    <section className="prefs__group" aria-labelledby="alerts-h">
      <h3 id="alerts-h">Alerts</h3>
      <p className="prefs__note">
        Alerts are activity-only: Aurora's server watches the space-weather forecast and tells you when activity could reach your area tonight. It cannot see clouds for you: we check clouds when you open the app.
      </p>
      <p className="prefs__note">On iPhone, alerts work only after you add Aurora to your Home Screen (Share, then Add to Home Screen) and open it from there.</p>
      <p className="prefs__threshold num">
        {kp !== null ? `Threshold: ${kpWords(kp)}` : 'Threshold: not available'}
      </p>
      <p className="prefs__note prefs__fixed3">
        {'kp' in threshold
          ? `The least activity that could put aurora in view at the best-placed site within ${formatDuration(maxDriveMin)} (${threshold.siteName}), at magnetic midnight in a dark, moonless sky. Sites closed at night or needing a permit are left out. An approximation: moon and twilight would need more.`
          : threshold.reason}
      </p>
      <label className="prefs__check">
        <input type="checkbox" checked={settings.quietHours !== null} onChange={(e) => update({ quietHours: e.target.checked ? { start: '23:00', end: '07:00' } : null })} />
        Quiet hours
      </label>
      <div className="prefs__btns">
        <label className="prefs__field"><span>From</span><input type="time" disabled={!settings.quietHours} value={settings.quietHours?.start ?? '23:00'} onChange={(e) => settings.quietHours && e.target.value && update({ quietHours: { ...settings.quietHours, start: e.target.value } })} /></label>
        <label className="prefs__field"><span>To</span><input type="time" disabled={!settings.quietHours} value={settings.quietHours?.end ?? '07:00'} onChange={(e) => settings.quietHours && e.target.value && update({ quietHours: { ...settings.quietHours, end: e.target.value } })} /></label>
      </div>
      <div className="seg prefs__seg" role="radiogroup" aria-label="Alerts per night, at most">
        {CAPS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={settings.nightlyCap === c} className="seg__btn" onClick={() => update({ nightlyCap: c })}>
            {c} a night
          </button>
        ))}
      </div>
      {codeRequired && !device && (
        <label className="prefs__field">
          <span>Registration code</span>
          <input type="text" autoComplete="off" autoCapitalize="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
      )}
      <div className="prefs__btns">
        {alertsOn ? (
          <button type="button" className="btn" disabled={busy} onClick={() => run(async () => { await withDevice(settings, onChange, sendTest); return 'Test alert sent. It should arrive within a minute.'; })}>Send a test alert</button>
        ) : (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={turnOn}>Turn on alerts</button>
        )}
        <button type="button" className="btn" disabled={busy || !device} onClick={() => void removeAll()}>Turn off and delete everything</button>
      </div>
      <p className="prefs__msg prefs__msg--two prefs__status" role="status">{status || (alertsOn ? '' : 'Alerts are off.')}</p>

      <label className="prefs__check">
        <input type="checkbox" checked={settings.shareReports} disabled={busy} onChange={(e) => setSharing(e.target.checked)} />
        Share my reports
      </label>
      <p className="prefs__note">
        Off by default. When on, your "Did you see it?" answers from live trips are sent to Aurora's server with the site and the night, never your location, so the forecasts can be checked against what people saw. If alerts are off, turning this on registers this phone with the server under a random id (no location); turning it off deletes that record.
      </p>
    </section>
  );
}
