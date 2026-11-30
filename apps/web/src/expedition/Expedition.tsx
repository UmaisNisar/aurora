import { useEffect, useId, useRef, useState } from 'react';
import type { BundleMode, DarkClass, Site, SiteEvaluation, SlotView } from '@aurora/core';
import { AccessCard } from '../components/Briefing.tsx';
import { ExperimentalTag, StateLabel } from '../components/Badges.tsx';
import { TimelineStrip } from '../components/TimelineStrip.tsx';
import { chanceDisplay } from '../lib/chance.ts';
import { fastForward, isAtSite, minutesUntil, windowPhase } from '../lib/clock.ts';
import { formatDuration, formatTime } from '../lib/format.ts';
import { OUTCOMES, saveOutcome, type Outcome } from './outcomes.ts';
import './expedition.css';

export interface ExpeditionProps {
  evaluation: SiteEvaluation;
  site: Site;
  bundle: { bundleId: string; mode: BundleMode; label: string };
  /** The evaluation's reference time: the app clock starts here. */
  referenceNow: string;
  timeZone: string;
  onExit: () => void;
}

const PREPARE = [
  'Warm layers, hat, gloves and boots: standing still for an hour feels much colder than the drive.',
  'A red light, or a torch with red film, to keep your night vision.',
  'Tell someone your plan: where you are going and when you will be back.',
  'Fuel up before you leave town. Rural stations often close early.',
  'Charge your phone and bring a car charger.',
];
const SAFETY = [
  "Don't stop on highway shoulders to look. Pull into a lot or a side road.",
  'Watch for deer and moose on rural roads after dark.',
  'Check road conditions and closures before you leave.',
  'Park legally and respect posted hours and private property.',
];
const DARK_WORD: Record<DarkClass, string> = { 'not-dark': 'Not dark yet', 'twilight-dark': 'Twilight', 'fully-dark': 'Fully dark' };
const SLOT_MS = 30 * 60_000;

function slotAt(slots: readonly SlotView[], iso: string): SlotView | null {
  const t = Date.parse(iso);
  return slots.find((s) => t >= Date.parse(s.time) && t < Date.parse(s.time) + SLOT_MS) ?? null;
}

function Conditions({ title, slot }: { title: string; slot: SlotView | null }) {
  const clouds = slot ? Object.entries(slot.ceffByModel) : [];
  return (
    <div className="xcond">
      <h4>{title}</h4>
      {!slot ? (
        <p>Not in this data.</p>
      ) : (
        <dl>
          <div><dt>Darkness</dt><dd>{DARK_WORD[slot.dark]}</dd></div>
          <div><dt>Moon</dt><dd>{slot.moonAltDeg > 0 ? `Up, ${Math.round(slot.moonIllum * 100)}% lit` : 'Below the horizon'}</dd></div>
          <div>
            <dt>Cloud</dt>
            <dd className="num">{clouds.length ? clouds.map(([m, c]) => `${m.toUpperCase()} ${c === null ? 'no data' : `${Math.round(c)}%`}`).join(' · ') : 'No cloud data'}</dd>
          </div>
          <div><dt>Temperature</dt><dd className="xmissing">Temperature not in this data yet</dd></div>
        </dl>
      )}
    </div>
  );
}

/** Screen Wake Lock while at the site, where supported. Missing support is not an error. */
function useWakeLock(active: boolean): 'on' | 'unsupported' | 'off' {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!active || !supported) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (l) => {
          if (cancelled) return void l.release();
          lock = l;
          setOn(true);
          l.addEventListener('release', () => setOn(false));
        },
        () => setOn(false),
      );
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [active, supported]);
  return !supported ? 'unsupported' : on ? 'on' : 'off';
}

export function Expedition({ evaluation: e, site, bundle, referenceNow, timeZone, onExit }: ExpeditionProps) {
  const simulated = bundle.mode !== 'live';
  const [clock, setClock] = useState(() => Date.parse(referenceNow));
  const [red, setRed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [saved, setSaved] = useState<string>('');
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const atSite = isAtSite(clock, e.arrival);
  const wake = useWakeLock(atSite);
  const clockIso = new Date(clock).toISOString();
  const t = (iso: string, round = 0) => formatTime(iso, timeZone, round, referenceNow);
  const c = chanceDisplay(e.p, e.pLow, e.pHigh);
  const phase = windowPhase(e.window, clock);
  const toArrive = minutesUntil(e.arrival, clock);
  const timelineEnd = e.window?.end;

  useEffect(() => rootRef.current?.focus(), []);

  const report = () => {
    if (!outcome) return;
    const ok = saveOutcome({ siteId: site.id, bundleId: bundle.bundleId, mode: bundle.mode, outcome, at: clockIso });
    setSaved(ok ? `Saved at ${t(clockIso)}${simulated ? ` (${bundle.mode} time)` : ''}.` : "Couldn't save: storage is blocked on this device.");
  };

  const atSiteBlock = (
    <section className="xblock xsite" aria-labelledby={`${titleId}-site`}>
      <h3 id={`${titleId}-site`}>At the site</h3>
      <label className="xtoggle">
        Red-light mode
        <input type="checkbox" role="switch" checked={red} onChange={(ev) => setRed(ev.target.checked)} />
      </label>
      <p className="xlook">Look north, low over the horizon.</p>
      <p className="xsmall">
        The northern horizon here is assumed to be about {site.horizonDeg}° high{site.openWaterNorth ? ', over open water' : ''}. Give your eyes 15–20 minutes to adjust, and try your phone camera: it often shows colour before your eyes do.
      </p>
      <p className="xsmall">{wake === 'on' ? 'The screen will stay on while this is open.' : wake === 'unsupported' ? 'This browser cannot keep the screen on; it may dim.' : 'The screen may dim.'}</p>
      <fieldset className="xreport">
        <legend>Did you see it?</legend>
        {OUTCOMES.map((o) => (
          <label key={o.id} className="xreport__opt">
            <input type="radio" name="outcome" value={o.id} checked={outcome === o.id} onChange={() => { setOutcome(o.id); setSaved(''); }} />
            {o.label}
          </label>
        ))}
        <button type="button" className="xbtn xbtn--primary" disabled={!outcome} onClick={report}>Save report</button>
        <p className="xsmall" role="status">{saved || 'Saved on this device only. Nothing is sent.'}</p>
      </fieldset>
    </section>
  );

  return (
    <div
      ref={rootRef}
      className={`exp${red ? ' exp--red' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(ev) => ev.key === 'Escape' && onExit()}
    >
      <div className="exp__scroll">
        <div className="exp__bar">
          <span className="exp__pass">For passengers</span>
          <button type="button" className="xbtn" onClick={onExit}>Exit</button>
        </div>

        <header className="xhead">
          <p className="xeyebrow">{atSite ? 'You are at' : 'Heading to'}</p>
          <h2 id={titleId}>{site.name}</h2>
          <p className="xbig num">{atSite ? `Arrived about ${t(e.arrival, -5)}` : `ETA ≈${t(e.arrival, -5)} · in ${formatDuration(toArrive)}`}</p>
          <p className="xbig xbig--accent num" aria-live="polite">{phase.text}</p>
          {simulated && (
            <div className="xclock">
              <span className="num">{bundle.mode === 'replay' ? 'Replay time' : 'Recorded-data time'}: {t(clockIso)}</span>
              <button type="button" className="xbtn" onClick={() => setClock(fastForward(clock))} aria-label={`Fast-forward ${bundle.mode === 'replay' ? 'replay' : 'recorded-data'} time by 30 minutes`}>
                +30 min
              </button>
            </div>
          )}
        </header>

        {atSite && atSiteBlock}

        <section className="xblock">
          <h3>The verdict now</h3>
          <div className="xverdict">
            <StateLabel state={e.state} />
            <ExperimentalTag />
          </div>
          <p className="xbig num">{c.text}</p>
          <p className="xsmall">
            As evaluated at {t(referenceNow)}. This {bundle.mode === 'live' ? 'forecast' : `${bundle.mode} data`} does not update during the trip.
          </p>
        </section>

        <section className="xblock">
          <h3>Window outlook</h3>
          {timelineEnd && clock < Date.parse(timelineEnd) ? (
            <TimelineStrip key={clock} evaluation={e} timeZone={timeZone} from={clockIso} to={timelineEnd} />
          ) : (
            <p className="xsmall">{e.window ? 'The viewing window has ended.' : 'No viewing window in this data.'}</p>
          )}
        </section>

        <section className="xblock">
          <h3>Conditions</h3>
          <div className="xconds">
            <Conditions title={`At arrival, ${t(e.arrival, -5)}`} slot={slotAt(e.slots, e.arrival)} />
            <Conditions title={e.window ? `Window start, ${t(e.window.start)}` : 'Window start'} slot={e.window ? slotAt(e.slots, e.window.start) : null} />
          </div>
        </section>

        {!atSite && (
          <section className="xblock">
            <h3>Prepare</h3>
            <ul className="xcheck">
              {PREPARE.map((p) => (
                <li key={p}><label><input type="checkbox" /> {p}</label></li>
              ))}
            </ul>
          </section>
        )}

        <section className="xblock">
          <h3>Safety</h3>
          <ul className="xlist">{SAFETY.map((s) => <li key={s}>{s}</li>)}</ul>
        </section>

        <div className="xaccess">
          <AccessCard access={site.access} referenceNow={referenceNow} timeZone={timeZone} />
        </div>
      </div>
      {red && <div className="exp__redfilter" aria-hidden="true" />}
    </div>
  );
}
