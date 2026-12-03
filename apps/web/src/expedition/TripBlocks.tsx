// Expedition building blocks (UX_DESIGN section 5): leave-by countdown, "If it gets worse", conditions with wind
// chill, clothing, where to look with a compass, and the OVATION nowcast. Fixed-size blocks: values change in place.
import { useEffect, useRef, useState } from 'react';
import {
  CLOTHING, clothingBand, compassWord, feelsLike, whereToLook, windChill, type Deterioration, type Site, type SiteEvaluation, type SlotView,
} from '@aurora/core';
import { StateLabel } from '../components/Badges.tsx';
import { RouteLink } from '../components/Briefing.tsx';
import { chanceDisplay } from '../lib/chance.ts';
import { formatDuration } from '../lib/format.ts';
import { ACCESS_LABEL, REC_STATE_META } from '../lib/states.ts';
import type { OvationReply, OvationRequest } from './ovation.worker.ts';
import type { OvationNear } from './ovation.ts';
import type { WeatherAt } from './trip.ts';

type T = (iso: string, round?: number) => string;
type Range = (startIso: string, endIso: string) => string;

export function LeaveBy({ leaveBy, nowMs, t, onLeave }: { leaveBy: string; nowMs: number; t: T; onLeave: () => void }) {
  const min = Math.ceil((Date.parse(leaveBy) - nowMs) / 60_000);
  return (
    <section className="xblock xleave" aria-label="Leave by">
      <p className="xbig num">Leave by {t(leaveBy, 5)}</p>
      <p className="xbig xbig--accent num" aria-live="polite">{min > 0 ? `in ${formatDuration(min)}` : 'Time to leave'}</p>
      <button type="button" className="xbtn xbtn--primary" onClick={onLeave}>Leaving now</button>
      <p className="xsmall">Until you tap this, Aurora assumes you leave at the leave-by time.</p>
    </section>
  );
}

const NOTICE: Record<Deterioration['kind'], (d: Deterioration) => string> = {
  'state-drop': (d) => (d.kind === 'state-drop' ? `Got worse: ${REC_STATE_META[d.from].short} → ${REC_STATE_META[d.to].short}` : ''),
  'window-short': (d) => (d.kind === 'window-short' ? `Window now ${formatDuration(d.minutes)}, under your ${formatDuration(d.minWindowMin)} minimum` : ''),
  'cant-tell': () => "Can't tell right now: forecast inputs are missing or out of date",
};

/** One glanceable line. Never asks for anything. */
export function ChangeNotice({ notice }: { notice: Deterioration }) {
  return <p className="xnotice" role="status">{NOTICE[notice.kind](notice)}</p>;
}

function Option({ title, name, e, t, range, access }: { title: string; name: string; e: SiteEvaluation; t: T; range: Range; access?: Site['access'] }) {
  return (
    <div className="xopt">
      <h4>{title}</h4>
      <p className="xopt__name">{name}</p>
      <StateLabel state={e.state} />
      <dl>
        <div><dt>Arrive</dt><dd className="num">≈{t(e.arrival, -5)}</dd></div>
        <div><dt>Window</dt><dd className="num">{e.window ? range(e.window.start, e.window.end) : 'None'}</dd></div>
        <div><dt>Chance</dt><dd className="num">{chanceDisplay(e.p, e.pLow, e.pHigh).text}</dd></div>
        {/* A place suggested mid-trip carries its access caveat: never a destination without it. */}
        {access && <div><dt>Access</dt><dd className="xopt__access">{ACCESS_LABEL[access.status]}</dd></div>}
      </dl>
    </div>
  );
}

export function RerouteCard({ current, alt, currentName, altSite, addedMin, t, range, onSwitch }: { current: SiteEvaluation; alt: SiteEvaluation; currentName: string; altSite: Site; addedMin: number; t: T; range: Range; onSwitch: () => void }) {
  return (
    <section className="xblock xreroute" aria-label="A better option">
      <h3>A better option</h3>
      <div className="xopts">
        <Option title="Current" name={currentName} e={current} t={t} range={range} />
        <Option title="Instead" name={altSite.name} e={alt} t={t} range={range} access={altSite.access} />
      </div>
      <p className="xsmall num">{addedMin > 0 ? `Adds about ${formatDuration(addedMin)} of driving.` : 'No extra driving.'} Experimental estimate. Decide when you are stopped; nothing here needs an answer.</p>
      <div className="xopts">
        <button type="button" className="xbtn" onClick={onSwitch}>Switch to {altSite.name.split(/[,(]/)[0]!.trim()}</button>
        <RouteLink to={altSite} className="xbtn" />
      </div>
    </section>
  );
}

const OUT_OF_DATE = 'Temperature forecast out of date';
const fromLine = (w: WeatherAt, t: T) => (w.forecastFrom ? `Forecast from ${t(w.forecastFrom)}` : 'Forecast time unknown');

/** Temperature and wind chill rows for one moment; "No temperature forecast in this data" when absent, never stale numbers. */
export function WeatherRows({ w, t }: { w: WeatherAt | null; t: T }) {
  if (w?.stale) return <div><dt>Temperature</dt><dd className="xmissing">{OUT_OF_DATE} ({fromLine(w, t).toLowerCase()})</dd></div>;
  if (!w || w.tempC === null) return <div><dt>Temperature</dt><dd className="xmissing">No temperature forecast in this data</dd></div>;
  const wc = windChill(w.tempC, w.windKmh);
  return (
    <>
      <div><dt>Temperature</dt><dd className="num">{Math.round(w.tempC)} °C{w.windKmh === null ? ', wind not in this data' : `, wind ${Math.round(w.windKmh)} km/h`}<small className="xfrom">{fromLine(w, t)}</small></dd></div>
      <div><dt>Wind chill</dt><dd className="num">{wc.valid ? `${Math.round(wc.valueC)}` : wc.text}</dd></div>
    </>
  );
}

export function Clothing({ samples, t }: { samples: (WeatherAt | null)[]; t: T }) {
  const old = samples.find((w) => w?.stale);
  if (old) {
    return <p className="xsmall">{OUT_OF_DATE} ({fromLine(old, t).toLowerCase()}). Dress for the coldest night you expect: standing still for an hour feels much colder than the drive.</p>;
  }
  const values = samples.flatMap((w) => {
    const v = w ? feelsLike(w.tempC, windChill(w.tempC, w.windKmh)) : null;
    return v === null ? [] : [v];
  });
  if (!values.length) {
    return <p className="xsmall">No temperature forecast in this data. Dress for the coldest night you expect: standing still for an hour feels much colder than the drive.</p>;
  }
  const coldest = Math.min(...values);
  const band = CLOTHING[clothingBand(coldest)];
  return (
    <div className="xclothing">
      <p className="xbig num">Feels like {Math.round(coldest)} °C at its coldest · {band.risk}</p>
      <p className="xsmall">{band.advice} Bands from Environment Canada's wind-chill risk categories. {samples.find((w) => w?.forecastFrom) ? `${fromLine(samples.find((w) => w?.forecastFrom)!, t)}.` : ''}</p>
    </div>
  );
}

// ─── Where to look ───
type CompassState = 'idle' | 'ask' | 'on' | 'denied' | 'none';
type IosOrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };
type PermissionCtor = { requestPermission?: () => Promise<'granted' | 'denied'> };

/** DeviceOrientation heading. iOS needs a tap for permission; anything missing leaves the text bearing only. */
function useCompass(): { state: CompassState; heading: number | null; start: () => void } {
  const ctor = typeof DeviceOrientationEvent === 'undefined' ? null : (DeviceOrientationEvent as unknown as PermissionCtor);
  const [state, setState] = useState<CompassState>(!ctor ? 'none' : typeof ctor.requestPermission === 'function' ? 'ask' : 'idle');
  const [heading, setHeading] = useState<number | null>(null);
  const [listening, setListening] = useState(state === 'idle');
  useEffect(() => {
    if (!listening) return;
    const absolute = 'ondeviceorientationabsolute' in window;
    const type = absolute ? 'deviceorientationabsolute' : 'deviceorientation';
    const on = (ev: Event) => {
      const e = ev as IosOrientationEvent;
      const h = typeof e.webkitCompassHeading === 'number' ? e.webkitCompassHeading : (absolute || e.absolute) && e.alpha !== null ? 360 - e.alpha : null;
      if (h === null) return;
      setHeading(h);
      setState('on');
    };
    window.addEventListener(type, on);
    return () => window.removeEventListener(type, on);
  }, [listening]);
  const start = () => {
    ctor?.requestPermission?.().then((r) => (r === 'granted' ? setListening(true) : setState('denied')), () => setState('denied'));
  };
  return { state, heading, start };
}

/** The in-window slot with the highest visibility: whose forecast Kp and time place the oval. */
const peakSlot = (slots: readonly SlotView[]) => slots.filter((s) => s.inWindow).reduce<SlotView | null>((b, s) => (!b || s.visibility > b.visibility ? s : b), null);

export function WhereToLook({ site, evaluation, t }: { site: Site; evaluation: SiteEvaluation; t: T }) {
  const slot = peakSlot(evaluation.slots);
  const look = whereToLook({ site, kp: slot?.kpMedian ?? null, atMs: slot ? Date.parse(slot.time) + 15 * 60_000 : 0 });
  const compass = useCompass();
  const az = Math.round(look.azimuthDeg);
  const bearing = `${compassWord(az)} (${az}° from true north)`;
  const main = look.kind === 'number'
    ? look.belowHorizon ? `Look ${compassWord(az)}, right at the horizon` : `Look ${compassWord(az)}, about ${Math.round(look.elevationDeg)}° up`
    : look.kind === 'overhead' ? `Look ${compassWord(az)} and high: it may reach overhead` : 'Look north, low over the horizon';
  const detail = look.kind === 'number'
    ? `${look.belowHorizon ? `At the forecast activity the lower edge stays below your ~${site.horizonDeg}° northern horizon; tall rays may still show. ` : ''}From the forecast Kp ${slot!.kpMedian!.toFixed(1)} around ${t(slot!.time)} and the visibility model (experimental). Bearing ${bearing}, toward the geomagnetic pole.`
    : look.kind === 'overhead' ? `Bearing ${bearing}, toward the geomagnetic pole. Experimental.` : `No height estimate: ${look.reason}. Bearing ${bearing}.`;
  const rot = compass.heading === null ? null : (look.azimuthDeg - compass.heading + 360) % 360;
  return (
    <div className="xlookbox">
      <div className="xcompass" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="64" height="64" style={{ transform: `rotate(${rot ?? 0}deg)`, opacity: rot === null ? 0.35 : 1 }}>
          <circle cx="32" cy="32" r="30" fill="none" stroke="currentColor" strokeOpacity="0.3" />
          <path d="M32 6 L41 38 L32 32 L23 38 Z" fill="currentColor" />
        </svg>
      </div>
      <div>
        <p className="xlook">{main}</p>
        <p className="xsmall">{detail}</p>
        <p className="xsmall xcompass__line">
          {compass.state === 'on' ? 'The arrow points that way. Phone compasses are often 10° or more off.'
            : compass.state === 'ask' ? <button type="button" className="xbtn" onClick={compass.start}>Use compass</button>
              : compass.state === 'denied' ? 'Compass permission was not given. Use the bearing above.'
                : 'No compass on this device. Use the bearing above.'}
        </p>
      </div>
    </div>
  );
}

// ─── OVATION nowcast ───
const OVATION_HARD_MIN = 30; // FORECASTING_METHODOLOGY §11.2: OVATION past 30 min is unusable

export function useOvation(active: boolean, lat: number, lon: number, refreshKey: number): { value: OvationNear | null; failed: boolean } {
  const [state, setState] = useState<{ value: OvationNear | null; failed: boolean }>({ value: null, failed: false });
  const worker = useRef<Worker | null>(null);
  useEffect(() => () => worker.current?.terminate(), []);
  useEffect(() => {
    if (!active) return;
    worker.current ??= new Worker(new URL('./ovation.worker.ts', import.meta.url), { type: 'module' });
    worker.current.onmessage = (e: MessageEvent<OvationReply>) => setState(e.data.ok ? { value: e.data.value, failed: false } : { value: null, failed: true });
    worker.current.postMessage({ lat, lon } satisfies OvationRequest);
  }, [active, lat, lon, refreshKey]);
  return state;
}

export function OvationLine({ value, failed, nowMs, t }: { value: OvationNear | null; failed: boolean; nowMs: number; t: T }) {
  let text: string;
  if (value) {
    const age = Math.round((nowMs - Date.parse(value.observedAt)) / 60_000);
    text = age > OVATION_HARD_MIN
      ? `NOAA OVATION nowcast is ${formatDuration(age)} old: not shown.`
      : `Here ${Math.round(value.here)}% · highest within view to the north ${Math.round(value.northMax)}% · for ${t(value.forecastAt)}, observed ${formatDuration(Math.max(0, age))} ago.`;
  } else text = failed ? "Couldn't get the NOAA OVATION nowcast." : 'Getting the NOAA OVATION nowcast…';
  return (
    <div className="xovation">
      <h4>Overhead probability from NOAA OVATION, not a sighting chance</h4>
      <p className="xsmall num">{text}</p>
    </div>
  );
}
