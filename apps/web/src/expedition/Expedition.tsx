import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  accessTier, deterioration, evaluate, optionOf, rerouteSuggestion,
  type Bundle, type DarkClass, type Deterioration, type RerouteBudget, type Site, type SiteEvaluation, type SlotView, type TripPrefs,
} from '@aurora/core';
import { AccessCard, RouteLink } from '../components/Briefing.tsx';
import { ExperimentalTag, StateLabel } from '../components/Badges.tsx';
import { TimelineStrip } from '../components/TimelineStrip.tsx';
import { chanceDisplay } from '../lib/chance.ts';
import { fastForward, minutesUntil, windowPhase } from '../lib/clock.ts';
import { formatDuration, formatTime, formatTimeRange } from '../lib/format.ts';
import { REC_STATE_META } from '../lib/states.ts';
import { loadAlerts } from '../alerts/alerts.ts';
import { OutcomeForm } from './OutcomeForm.tsx';
import { nightOf, saveOutcome, savePending, type Answers } from './outcomes.ts';
import { ChangeNotice, Clothing, LeaveBy, OvationLine, RerouteCard, useOvation, WeatherRows, WhereToLook } from './TripBlocks.tsx';
import { departedAt, positionAt, weatherAt, type Leg, type WeatherAt } from './trip.ts';
import './expedition.css';

export interface ExpeditionProps {
  /** The evaluation the user started from (from the start point). */
  evaluation: SiteEvaluation;
  site: Site;
  bundle: Bundle;
  trip: TripPrefs;
  /** Live: the engine clock (advances every minute). Ignored for recorded/replay, which keep their own clock. */
  liveNowMs: number;
  referenceNow: string;
  timeZone: string;
  onExit: () => void;
  /** A report was saved on a live trip: upload it if sharing is on (App owns the alert settings). */
  onReported?: () => void;
}

const PREPARE = [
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
/** FORECASTING_METHODOLOGY §10.4: re-evaluated every 10 minutes. */
const REEVAL_MS = 10 * 60_000;
const NEAR_SITE_MIN = 60;

function slotAt(slots: readonly SlotView[], iso: string): SlotView | null {
  const t = Date.parse(iso);
  return slots.find((s) => t >= Date.parse(s.time) && t < Date.parse(s.time) + SLOT_MS) ?? null;
}

function Conditions({ title, slot, weather, t }: { title: string; slot: SlotView | null; weather: WeatherAt | null; t: (iso: string) => string }) {
  const clouds = slot ? Object.entries(slot.ceffByModel) : [];
  return (
    <div className="xcond">
      <h4>{title}</h4>
      {!slot ? (
        <p>Not in this data.</p>
      ) : (
        <dl>
          <WeatherRows w={weather} t={t} />
          <div><dt>Darkness</dt><dd>{DARK_WORD[slot.dark]}</dd></div>
          <div><dt>Moon</dt><dd>{slot.moonAltDeg > 0 ? `Up, ${Math.round(slot.moonIllum * 100)}% lit` : 'Below the horizon'}</dd></div>
          <div>
            <dt>Cloud</dt>
            <dd className="num">{clouds.length ? clouds.map(([m, c]) => `${m.toUpperCase()} ${c === null ? 'no data' : `${Math.round(c)}%`}`).join(' · ') : 'No cloud data'}</dd>
          </div>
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

interface Check {
  current: SiteEvaluation;
  checkedMs: number;
  notice: Deterioration | null;
  reroute: { alt: SiteEvaluation; addedMin: number } | null;
}


export function Expedition({ evaluation, site: startSite, bundle, trip, liveNowMs, referenceNow, timeZone, onExit, onReported }: ExpeditionProps) {
  const live = bundle.mode === 'live';
  const [startedMs] = useState(() => (live ? liveNowMs : Date.parse(referenceNow)));
  const [simClock, setSimClock] = useState(startedMs);
  const clock = live ? liveNowMs : simClock;
  const sitesById = useMemo(() => new Map(bundle.sites.map((s) => [s.id, s])), [bundle]);
  const bundleRef = useRef(bundle);
  bundleRef.current = bundle;

  // Live: the baseline is the trip's own first evaluation (straight-line, departing now), so later checks compare like with like.
  const [first] = useState<SiteEvaluation>(() => (live ? evaluate(bundle, trip, new Date(startedMs)).ranked.find((r) => r.siteId === startSite.id) : null) ?? evaluation);
  const [leg, setLeg] = useState<Leg>(() => ({ from: trip.origin, to: startSite, destId: startSite.id, startMs: null, travelMs: Date.parse(first.arrival) - Date.parse(first.departure) }));
  const [baseline, setBaseline] = useState({ state: first.state, window: first.window });
  const [budget, setBudget] = useState<RerouteBudget>({ originalDriveMin: first.drive.minutes, addedSoFarMin: 0, suggested: [] });
  const [check, setCheck] = useState<Check>({ current: first, checkedMs: startedMs, notice: null, reroute: null });
  const tripId = `${new Date(startedMs).toISOString()}|${startSite.id}`;
  const site = sitesById.get(leg.destId) ?? startSite;
  const e = live ? check.current : evaluation;

  const leaveByMs = first.leaveBy ? Date.parse(first.leaveBy) : null;
  const departed = departedAt(leg, leaveByMs, startedMs, clock);
  const arrivalMs = departed === null ? null : departed + leg.travelMs;
  const atSite = arrivalMs !== null && clock >= arrivalMs;
  const wake = useWakeLock(atSite);
  const [red, setRed] = useState(false);
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const clockIso = new Date(clock).toISOString();
  const t = (iso: string, round = 0) => formatTime(iso, timeZone, round, referenceNow);
  const range = (a: string, b: string) => formatTimeRange(a, b, timeZone, referenceNow);
  const c = chanceDisplay(e.p, e.pLow, e.pHigh);
  const phase = windowPhase(e.window, clock);
  const tick = Math.floor((clock - startedMs) / REEVAL_MS);

  useEffect(() => rootRef.current?.focus(), []);

  // The "next open" ask (methodology §12.1), for live trips only: replays and recordings are practice.
  useEffect(() => {
    if (!live) return;
    savePending({
      tripId, siteId: site.id, siteName: site.name, bundleId: bundle.bundleId, night: nightOf(new Date(startedMs).toISOString(), timeZone),
      arrivalAt: new Date(arrivalMs ?? startedMs + leg.travelMs).toISOString(), methodVersion: first.methodVersion, stateShown: first.state, pShown: first.p,
    });
  }, [live, tripId, site, bundle.bundleId, startedMs, timeZone, arrivalMs, leg.travelMs, first]);

  // Live re-evaluation every 10 min from the estimated position, departing now (once left).
  useEffect(() => {
    if (!live || tick === 0) return;
    const dep = departedAt(leg, leaveByMs, startedMs, clock);
    const r = evaluate(bundleRef.current, { ...trip, origin: positionAt(leg, dep, clock), earliestDeparture: dep === null ? trip.earliestDeparture : null }, new Date(clock));
    const current = r.ranked.find((x) => x.siteId === leg.destId);
    if (!current) return;
    const notice = deterioration(baseline, current, trip.minWindowMin);
    // Never suggest a site posted closed at night or needing a permit (tiers 2 and 3).
    const alts = r.ranked.filter((x) => accessTier(sitesById.get(x.siteId)?.access.status ?? 'unknown') < 2);
    const s = notice ? rerouteSuggestion(optionOf(current), alts.map(optionOf), budget) : null;
    const alt = s ? alts.find((x) => x.siteId === s.option.siteId) ?? null : null;
    setCheck({ current, checkedMs: clock, notice, reroute: alt && s ? { alt, addedMin: s.addedMin } : null });
    if (alt && !budget.suggested.includes(alt.siteId)) setBudget((b) => ({ ...b, suggested: [...b.suggested, alt.siteId] }));
  }, [tick, live]); // exactly once per 10-minute tick, with the state of that moment

  const switchTo = (alt: SiteEvaluation, addedMin: number) => {
    const altSite = sitesById.get(alt.siteId);
    if (!altSite) return;
    setLeg({ from: positionAt(leg, departed, clock), to: altSite, destId: altSite.id, startMs: clock, travelMs: Date.parse(alt.arrival) - Date.parse(alt.departure) });
    setBudget((b) => ({ ...b, addedSoFarMin: b.addedSoFarMin + Math.max(0, addedMin) }));
    setBaseline({ state: alt.state, window: alt.window });
    setCheck({ current: alt, checkedMs: clock, notice: null, reroute: null });
  };

  const ovation = useOvation(live && (atSite || (arrivalMs !== null && (arrivalMs - clock) / 60_000 <= NEAR_SITE_MIN)), site.lat, site.lon, tick);

  const report = (a: Answers) => {
    const ok = saveOutcome({
      id: `${tripId}|site`, tripId, siteId: site.id, bundleId: bundle.bundleId, mode: bundle.mode, at: clockIso, night: nightOf(clockIso, timeZone),
      ...a, asked: 'site', methodVersion: e.methodVersion, stateShown: first.state, pShown: first.p, uploaded: false,
    });
    if (live) onReported?.();
    return ok ? `Saved at ${t(clockIso)}${live ? '' : ` (${bundle.mode} time)`}.` : "Couldn't save: storage is blocked on this device.";
  };
  const shareNote = live && loadAlerts().shareReports ? 'Saved on this device and shared (site and night only).' : 'Saved on this device only. Nothing is sent.';
  const arrivalWeather = weatherAt(site, bundle, arrivalMs !== null ? new Date(arrivalMs).toISOString() : e.arrival, clock);
  const windowWeather = e.window ? weatherAt(site, bundle, e.window.start, clock) : null;
  const changed = baseline.state !== e.state;

  return (
    <div ref={rootRef} className={`exp${red ? ' exp--red' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={(ev) => ev.key === 'Escape' && onExit()}>
      <div className="exp__scroll">
        <div className="exp__bar">
          <span className="exp__pass">For passengers</span>
          <RouteLink to={site} className="xbtn" />
          <button type="button" className="xbtn" onClick={onExit}>Exit</button>
        </div>

        <header className="xhead">
          <p className="xeyebrow">{atSite ? 'You are at' : 'Heading to'}</p>
          <h2 id={titleId}>{site.name}</h2>
          <p className="xbig num">
            {atSite ? `Arrived about ${t(new Date(arrivalMs!).toISOString(), -5)}` : arrivalMs !== null ? `ETA ≈${t(new Date(arrivalMs).toISOString(), -5)} · in ${formatDuration(minutesUntil(new Date(arrivalMs).toISOString(), clock))}` : `Drive ≈${formatDuration(Math.round(leg.travelMs / 60_000))} once you leave`}
          </p>
          <p className="xbig xbig--accent num" aria-live="polite">{phase.text}</p>
          {!live && (
            <div className="xclock">
              <span className="num">{bundle.mode === 'replay' ? 'Replay time' : 'Recorded-data time'}: {t(clockIso)}</span>
              <button type="button" className="xbtn" onClick={() => setSimClock(fastForward(simClock))} aria-label={`Fast-forward ${bundle.mode === 'replay' ? 'replay' : 'recorded-data'} time by 30 minutes`}>+30 min</button>
            </div>
          )}
        </header>

        {departed === null && first.leaveBy && <LeaveBy leaveBy={first.leaveBy} nowMs={clock} t={t} onLeave={() => setLeg((l) => ({ ...l, startMs: clock }))} />}
        {check.notice && <ChangeNotice notice={check.notice} />}
        {check.reroute && (
          <RerouteCard current={e} alt={check.reroute.alt} currentName={site.name} altSite={sitesById.get(check.reroute.alt.siteId)!} addedMin={check.reroute.addedMin} t={t} range={range}
            onSwitch={() => switchTo(check.reroute!.alt, check.reroute!.addedMin)} />
        )}

        {atSite && (
          <section className="xblock xsite" aria-labelledby={`${titleId}-site`}>
            <h3 id={`${titleId}-site`}>At the site</h3>
            <label className="xtoggle">
              Red-light mode
              <input type="checkbox" role="switch" checked={red} onChange={(ev) => setRed(ev.target.checked)} />
            </label>
            <WhereToLook site={site} evaluation={e} t={t} />
            <p className="xsmall">
              The northern horizon here is assumed to be about {site.horizonDeg}° high{site.openWaterNorth ? ', over open water' : ''}. Give your eyes 15–20 minutes to adjust, and try your phone camera: it often shows colour before your eyes do.
            </p>
            <p className="xsmall">{wake === 'on' ? 'The screen will stay on while this is open.' : wake === 'unsupported' ? 'This browser cannot keep the screen on; it may dim.' : 'The screen may dim.'}</p>
            <h3 className="xreport__title">Did you see it?</h3>
            <OutcomeForm onSave={report} note={shareNote} />
          </section>
        )}

        <section className="xblock">
          <h3>The verdict now</h3>
          <div className="xverdict">
            <StateLabel state={e.state} />
            {changed && <span className="xchanged">{`${REC_STATE_META[baseline.state].short} at the start`}</span>}
            <ExperimentalTag />
          </div>
          <p className="xbig num">{c.text}</p>
          <p className="xsmall">
            {live
              ? `Checked every 10 min, last at ${t(new Date(check.checkedMs).toISOString())}, from where you probably are: worked out from the time since you left, along a straight line. Aurora does not read your location.`
              : `As evaluated at ${t(referenceNow)}. This ${bundle.mode} data does not update during the trip.`}
          </p>
        </section>

        {live && (atSite || ovation.value || ovation.failed) && <OvationLine value={ovation.value} failed={ovation.failed} nowMs={clock} t={t} />}

        <section className="xblock">
          <h3>Window outlook</h3>
          {e.window && clock < Date.parse(e.window.end) ? (
            <TimelineStrip key={clock} evaluation={e} timeZone={timeZone} from={clockIso} to={e.window.end} />
          ) : (
            <p className="xsmall">{e.window ? 'The viewing window has ended.' : 'No viewing window in this data.'}</p>
          )}
        </section>

        <section className="xblock">
          <h3>Conditions</h3>
          <div className="xconds">
            <Conditions title={`At arrival, ${t(arrivalMs !== null ? new Date(arrivalMs).toISOString() : e.arrival, -5)}`} slot={slotAt(e.slots, arrivalMs !== null ? new Date(arrivalMs).toISOString() : e.arrival)} weather={arrivalWeather} t={t} />
            <Conditions title={e.window ? `Window start, ${t(e.window.start)}` : 'Window start'} slot={e.window ? slotAt(e.slots, e.window.start) : null} weather={windowWeather} t={t} />
          </div>
        </section>

        <section className="xblock">
          <h3>What to wear</h3>
          <Clothing samples={[arrivalWeather, windowWeather]} t={t} />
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
