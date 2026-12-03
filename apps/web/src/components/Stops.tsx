import { useState } from 'react';
import { candidateName, distanceText, isMuted, stopsForSite, type Candidate } from '../candidates/candidates.ts';
import { ACCESS_LABEL } from '../lib/states.ts';

/** "Check park rules · likely closed at night": the label, plus the closed flag in words when it adds something. */
export function accessLine(c: Candidate): string {
  const label = ACCESS_LABEL[c.access];
  return c.closed && c.access !== 'posted-hours-closed-at-night' ? `${label} · likely closed at night` : label;
}

export const DARKNESS_UNMEASURED = 'Darkness not yet measured';

export interface StopCardProps {
  stop: Candidate;
  /** Name of the forecast site whose forecast the stop uses (falls back to its id). */
  siteName: string;
  /** The loaded data has a forecast for that site. */
  siteInData: boolean;
  onOpenSite?: () => void;
  onClose: () => void;
}

/** A tapped dot. Fixed size; long text is clamped. Never presented as a recommended destination. */
export function StopCard({ stop, siteName, siteInData, onOpenSite, onClose }: StopCardProps) {
  const name = candidateName(stop);
  return (
    <aside className="stopcard glass chrome" aria-label={`Mapped stop: ${name}`} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="stopcard__top">
        <span className="stopcard__eyebrow">Mapped stop · not rated on its own</span>
        <button type="button" className="stopcard__close" aria-label="Close stop details" onClick={onClose}>×</button>
      </div>
      <h2 className="stopcard__name">{name}</h2>
      <p className={`stopcard__access${isMuted(stop) ? ' stopcard__access--muted' : ''}`}>{accessLine(stop)}</p>
      <p className="stopcard__reason">{stop.reason || 'No reason recorded for this label.'}</p>
      <p className="stopcard__one">{stop.area ? `In ${stop.area}` : 'Not in a mapped protected area'}</p>
      <p className="stopcard__line">Uses the forecast for {siteName} ({distanceText(stop.dSite)}).</p>
      {!siteInData && <p className="stopcard__one">That site has no forecast in the data shown now.</p>}
      <p className="stopcard__one">{DARKNESS_UNMEASURED}.</p>
      <div className="stopcard__links">
        {stop.src ? <a href={stop.src} target="_blank" rel="noreferrer">Open in OpenStreetMap</a> : <span>No source link</span>}
        {onOpenSite && <button type="button" onClick={onOpenSite}>Site forecast</button>}
      </div>
    </aside>
  );
}

const TOP_N = 5;

export interface NearbyStopsProps {
  siteId: string;
  /** Stops from the tiles around the site (any site's); this list keeps the site's own. */
  candidates: readonly Candidate[];
  pending: boolean;
  failed: boolean;
}

/**
 * "Other stops near here": the site's stops, best first, closed/permit never first. The box reserves the
 * top-5 height and the button slot, so nothing below moves when the tiles arrive.
 */
export function NearbyStops({ siteId, candidates, pending, failed }: NearbyStopsProps) {
  const [all, setAll] = useState(false);
  const stops = stopsForSite(candidates, siteId);
  const shown = all ? stops : stops.slice(0, TOP_N);
  let content;
  if (stops.length === 0 && pending) {
    content = (
      <ol className="stops__list" aria-busy="true" aria-label="Loading nearby stops">
        {Array.from({ length: TOP_N }, (_, i) => <li key={i} className="stop stop--skel"><span className="skel" /><span className="skel" /></li>)}
      </ol>
    );
  } else if (stops.length === 0) {
    content = <p className="stops__empty">{failed ? "Couldn't load nearby stops. Check your connection and open this briefing again." : 'No mapped public stops near this site.'}</p>;
  } else {
    content = (
      <ol className="stops__list">
        {shown.map((c) => {
          const muted = isMuted(c);
          return (
            <li key={c.id} className={`stop${muted ? ' stop--muted' : ''}`}>
              <span className="stop__name">{candidateName(c)}</span>
              <span className="stop__sub">{accessLine(c)} · {distanceText(c.dSite)}</span>
              {/* Fixed slot; left empty when the reason only repeats the label. */}
              <span className="stop__reason">{c.reason === ACCESS_LABEL[c.access] ? '' : c.reason}</span>
              {c.src && <a className="stop__src" href={c.src} target="_blank" rel="noreferrer" aria-label={`${candidateName(c)} in OpenStreetMap`}>OSM</a>}
            </li>
          );
        })}
      </ol>
    );
  }
  return (
    <section className="block stops" aria-labelledby="stops-title">
      <h3 id="stops-title" className="block__title">Other stops near here</h3>
      <p className="block__foot">Mapped stops that use this site&apos;s forecast. They are not rated on their own, and access is not confirmed. {DARKNESS_UNMEASURED}.</p>
      <div className="stops__box">{content}</div>
      <div className="stops__more">
        {stops.length > TOP_N && (
          <button type="button" className="dest__more" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? `Show the first ${TOP_N}` : `Show all ${stops.length}`}
          </button>
        )}
      </div>
    </section>
  );
}
