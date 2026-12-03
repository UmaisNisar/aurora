import type { AccessInfo, DriveEstimate, ExplainItem, InputFreshness, LatLon, Provenance, SiteEvaluation } from '@aurora/core';
import { isIos, routeHref } from '../lib/maps.ts';
import { chanceDisplay } from '../lib/chance.ts';
import { formatDuration, formatTime, formatTimeRange } from '../lib/format.ts';
import { ACCESS_LABEL, REC_STATE_META } from '../lib/states.ts';
import { safeHref } from '../lib/url.ts';
import { ExperimentalTag, FreshnessBadge, OriginBadge } from './Badges.tsx';

export interface VerdictHeaderProps {
  evaluation: SiteEvaluation;
  name: string;
  onBack?: () => void;
  onStart?: () => void;
  onShare?: () => void;
  /** Transient result of the last Share tap, e.g. "Copied". Fixed slot, so nothing moves. */
  shareStatus?: string;
  /** "Closed at night · not recommended" or "Permit needed"; null = no access warning. */
  accessTag?: string | null;
  /** The destination for the Route hand-off (destination only; no origin is sent). */
  routeTo?: LatLon;
}

/** Route: a link to the phone's maps app with only the destination in it. */
export function RouteLink({ to, className = 'btn' }: { to?: LatLon; className?: string }) {
  if (!to) return <button type="button" className={className} disabled>Route</button>;
  const ios = isIos();
  return (
    <a className={`${className} btn--link`} href={routeHref(to, ios)} target="_blank" rel="noopener noreferrer" aria-describedby="route-note">
      Route<span className="sr-only"> in {ios ? 'Apple Maps' : 'Google Maps'}</span>
    </a>
  );
}

/** The state and place sit in the sheet header above; this adds the reason and the actions. */
export function VerdictHeader({ evaluation: e, name, onBack, onStart, onShare, shareStatus, accessTag, routeTo }: VerdictHeaderProps) {
  return (
    <header className="verdict">
      <h2 className="sr-only">{`${name}: ${REC_STATE_META[e.state].label}${accessTag ? `, ${accessTag}` : ''}`}</h2>
      {onBack && (
        <button type="button" className="verdict__back" onClick={onBack}>
          <span aria-hidden="true">‹</span> All destinations
        </button>
      )}
      {accessTag && <p className="verdict__flag">{accessTag}</p>}
      <p className="verdict__reason">{e.stateReasons[0] ?? 'No reason was produced.'}</p>
      {/* The engine's own plain-language caps (long drive, missing inputs, switched-off ratings…). */}
      {e.caps.length > 0 && (
        <ul className="verdict__caps" aria-label="What limits this rating">
          {e.caps.map((c) => <li key={c}>{c}</li>)}
        </ul>
      )}
      <div className="verdict__actions">
        <button type="button" className="btn btn--primary" onClick={onStart} disabled={!onStart}>Start expedition</button>
        <RouteLink to={routeTo} />
        <button type="button" className="btn" onClick={onShare} disabled={!onShare}>{shareStatus || 'Share'}</button>
      </div>
      <p id="route-note" className="verdict__note">Route opens your maps app with only the destination; your start point is not sent.</p>
    </header>
  );
}

const CONF_LABEL = { low: 'Low', moderate: 'Moderate', high: 'High' } as const;

/** The engine's own drive label, "≈1 h 55 min (straight-line estimate, not a route)", split in two. */
export const driveShort = (d: DriveEstimate) => d.label.replace(/\s*\(.*\)\s*$/, '');
export const driveNote = (d: DriveEstimate) => /\(([^)]*)\)\s*$/.exec(d.label)?.[1] ?? (d.method === 'straight-line' ? 'straight-line estimate, not a route' : 'routed');

/** Four fixed-width tiles; values update in place. */
export function NumbersRow({ evaluation: e }: { evaluation: SiteEvaluation }) {
  const c = chanceDisplay(e.p, e.pLow, e.pHigh);
  return (
    <dl className="numbers">
      <div className="tile">
        <dt>Sighting chance</dt>
        <dd className="num" aria-label={c.spoken}>
          {c.point}
          <span className="tile__sub">{c.detail}</span>
        </dd>
        <ExperimentalTag />
      </div>
      <div className="tile">
        <dt>Confidence</dt>
        <dd>{CONF_LABEL[e.confidence.level]}</dd>
        <span className="tile__note">{e.confidence.weakest}</span>
      </div>
      <div className="tile">
        <dt>Window</dt>
        <dd className="num">{e.window ? formatDuration(e.window.minutes) : 'None'}</dd>
      </div>
      <div className="tile">
        <dt>Drive</dt>
        <dd className="num">{driveShort(e.drive)}</dd>
        <span className="tile__note">{driveNote(e.drive)}</span>
      </div>
    </dl>
  );
}

/** Wide-range explanation and the long-drive reminder (methodology section 10.2). */
export function ChanceNotes({ evaluation: e }: { evaluation: SiteEvaluation }) {
  const c = chanceDisplay(e.p, e.pLow, e.pHigh);
  const longDrive = e.drive.minutes > 120;
  if (c.kind !== 'wide' && !longDrive) return null;
  // Risks tied to an input (activity, sky, site facts) are what widen the range; access and timing notes are not.
  const causes = e.risks.filter((r) => r.provenanceIds.length > 0).slice(0, 3);
  return (
    <div className="notes">
      {c.kind === 'wide' && (
        <div className="note">
          <strong>The range is wide ({c.range}) · Experimental</strong>
          <p>
            The method is not calibrated, so the range matters more than the point.{' '}
            {causes.length ? 'The range is wide because:' : 'The range is wide because the estimate rests on unverified assumptions in the method.'}
          </p>
          {causes.length > 0 && <ul>{causes.map((r, i) => <li key={i}>{r.text}</li>)}</ul>}
        </div>
      )}
      {longDrive && <p className="note note--line">Experimental estimate. Check again before you leave.</p>}
    </div>
  );
}

/** Leave by · Arrive · Window, each a fixed 44 px row. Times in the user's zone, dated when not today. */
export function TimesRows({ evaluation: e, timeZone, refIso }: { evaluation: SiteEvaluation; timeZone: string; refIso: string }) {
  return (
    <dl className="times num">
      <div><dt>Leave by</dt><dd>{e.leaveBy ? formatTime(e.leaveBy, timeZone, 5, refIso) : 'No window, so no time to leave'}</dd></div>
      <div><dt>Arrive</dt><dd>≈{formatTime(e.arrival, timeZone, -5, refIso)} <small>if you leave at {formatTime(e.departure, timeZone, 5, refIso)}</small></dd></div>
      <div>
        <dt>Window</dt>
        <dd>{e.window ? formatTimeRange(e.window.start, e.window.end, timeZone, refIso) : 'None in this data'}</dd>
      </div>
    </dl>
  );
}

const TONE_MARK = { positive: '+', neutral: '·', negative: '!' } as const;

export function ExplainList({ title, items, provenance, emptyText }: { title: string; items: readonly ExplainItem[]; provenance: readonly Provenance[]; emptyText: string }) {
  const byId = new Map(provenance.map((p) => [p.id, p]));
  return (
    <section className="block">
      <h3 className="block__title">{title}</h3>
      {items.length === 0 ? (
        <p className="block__empty">{emptyText}</p>
      ) : (
        <ul className="explain">
          {items.map((it, i) => (
            <li key={i} className={`explain__item explain__item--${it.tone}`}>
              <span className="explain__mark" aria-hidden="true">{TONE_MARK[it.tone]}</span>
              <span>
                {it.text}{' '}
                {[...new Set(it.provenanceIds)].map((id) => {
                  const p = byId.get(id);
                  return p ? <span key={id} className="chip">{p.provider}</span> : null;
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export interface SourcesListProps {
  provenance: readonly Provenance[];
  freshness: readonly InputFreshness[];
  disclosure: readonly string[];
  methodVersion: string;
  timeZone: string;
}

export function SourcesList({ provenance, freshness, disclosure, methodVersion, timeZone }: SourcesListProps) {
  const fresh = new Map(freshness.map((f) => [f.provenanceId, f]));
  return (
    <section className="block" aria-labelledby="sources-title">
      <h3 id="sources-title" className="block__title">Sources &amp; freshness</h3>
      <p className="block__foot">Method {methodVersion} · Experimental, not calibrated</p>
      <h4 className="block__sub">About this data</h4>
      {disclosure.map((d, i) => <p key={i} className="disclosure">{d}</p>)}
      <h4 className="block__sub">Inputs</h4>
      <ul className="sources">
        {provenance.map((p) => {
          const f = fresh.get(p.id);
          return (
            <li key={p.id} className="source">
              <div className="source__top">
                {safeHref(p.url) ? (
                  <a href={safeHref(p.url) ?? undefined} target="_blank" rel="noreferrer" className="source__name">{p.provider}</a>
                ) : (
                  <span className="source__name">{p.provider}</span>
                )}
                <OriginBadge origin={p.origin} />
                {f && <FreshnessBadge status={f.status} text={f.text} />}
              </div>
              <div className="source__meta num">
                {p.product}{p.model ? ` · ${p.model}` : ''} · {p.issuedAt ? `${p.issuedAtBasis === 'published-header' ? 'published (server timestamp)' : 'issued'} ${formatTime(p.issuedAt, timeZone)} ${dateOf(p.issuedAt, timeZone)}` : 'issue time not stated'}
              </div>
              {f && <div className="source__meta">{f.text}</div>}
              {p.note && <div className="source__note">{p.note}</div>}
              <div className="source__meta">Licence: {p.licence}</div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const dateOf = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' });

function isWinter(iso: string, timeZone: string): boolean {
  const m = Number(new Intl.DateTimeFormat('en-US', { timeZone, month: 'numeric' }).format(new Date(iso)));
  return m >= 11 || m <= 4;
}

const FLAGGED: Partial<Record<AccessInfo['status'], string>> = {
  'posted-hours-closed-at-night': 'Posted hours say this site is closed at night. Not recommended for a night trip.',
  'permit-required': 'A permit is required here. Get one before you go.',
};
const UNCONFIRMED: readonly AccessInfo['status'][] = ['public-parking-hours-unknown', 'check-park-rules', 'unknown'];

/** `bortleEst` undefined: no darkness line; null: "not yet measured" (no value is ever filled in). */
export function AccessCard({ access, referenceNow, timeZone, bortleEst }: { access: AccessInfo; referenceNow: string; timeZone: string; bortleEst?: number | null }) {
  const flag = FLAGGED[access.status];
  return (
    <section className="block">
      <h3 className="block__title">At the site</h3>
      <div className="access">
        {flag && <p className="access__flag" role="note"><strong>{ACCESS_LABEL[access.status]}.</strong> {flag}</p>}
        {!flag && <strong className={`access__status access__status--${access.status}`}>{ACCESS_LABEL[access.status]}</strong>}
        <p>{access.note}</p>
        {UNCONFIRMED.includes(access.status) && <p className="access__check">Access is not confirmed. Check before you go.</p>}
        <p className="source__meta">
          Parking {access.parking === 'mapped' ? 'mapped' : 'unknown'}
          {access.walkInMeters !== null ? ` · walk in about ${Math.round(access.walkInMeters / 50) * 50} m` : ''}
        </p>
        {safeHref(access.sourceUrl) ? (
          <a href={safeHref(access.sourceUrl) ?? undefined} target="_blank" rel="noreferrer">
            Access source{access.checkedAt ? `, checked ${dateOf(access.checkedAt, timeZone)}` : ', check date not recorded'}
          </a>
        ) : access.sourceUrl ? (
          <p className="source__meta">Access source (not a web link): {access.sourceUrl}</p>
        ) : (
          <p className="source__meta">No source for access rules. Check before you go.</p>
        )}
        {bortleEst !== undefined && (
          <p className="source__meta">{bortleEst === null ? 'Darkness not yet measured.' : `Darkness: Bortle class about ${Math.round(bortleEst)} (estimate, not measured on site).`}</p>
        )}
        {access.winterCaveat && isWinter(referenceNow, timeZone) && (
          <p className="access__winter">Winter: the lot may not be ploughed or open. Check before you go.</p>
        )}
      </div>
    </section>
  );
}

/** Plain text for Share. Says what the data is; never includes the user's start point. */
export function shareText(e: SiteEvaluation, name: string, dataLabel: string, timeZone: string, refIso: string): string {
  const c = chanceDisplay(e.p, e.pLow, e.pHigh);
  const win = e.window ? `Window ${formatTimeRange(e.window.start, e.window.end, timeZone, refIso)}.` : 'No viewing window.';
  return `${REC_STATE_META[e.state].label} at ${name}: ${c.text}, experimental. ${win} Data: ${dataLabel}.`;
}
