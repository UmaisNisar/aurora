import type { AppState, EvaluationResult, SiteEvaluation } from '@aurora/core';
import { chanceDisplay } from '../lib/chance.ts';
import { formatTime, formatTimeRange } from '../lib/format.ts';
import { APP_STATE_META } from '../lib/states.ts';
import { ExperimentalTag, StateLabel } from './Badges.tsx';

export interface CollapsedSummaryProps {
  result: EvaluationResult;
  siteName: (siteId: string) => string;
  timeZone: string;
}

/** App states where the collapsed sheet gives the calm message instead of a destination. */
const CALM: readonly AppState[] = ['quiet', 'monitoring', 'cant-tell', 'stale'];
const CALM_TITLE: Partial<Record<AppState, string>> = {
  quiet: 'Nothing worth a trip tonight',
  monitoring: 'Nothing worth a trip yet',
  'cant-tell': "Can't give a reliable answer",
  stale: 'Forecast not current',
};

/** The one answer in the collapsed detent: three fixed rows, whatever the state. */
export function CollapsedSummary({ result, siteName, timeZone }: CollapsedSummaryProps) {
  const best = result.best;
  if (!best || CALM.includes(result.appState)) {
    const meta = APP_STATE_META[result.appState];
    const title = CALM_TITLE[result.appState] ?? meta.label;
    // The headline often opens with the title's words; show only what it adds.
    const first = result.headline.split('. ')[0] ?? '';
    const rest = first.replace(/\.$/, '') === title ? result.headline.slice(first.length + 2) : result.headline;
    const count = result.ranked.length ? ` ${result.ranked.length} places listed below.` : '';
    return <CollapsedMessage eyebrow={meta.label} color={meta.color} title={title} body={`${rest}${count}`.trim()} />;
  }
  return <SiteSummary evaluation={best} name={siteName(best.siteId)} timeZone={timeZone} refIso={result.referenceNow} />;
}

/** Same three rows for one destination: verdict, place + chance, leave/look times. */
export function SiteSummary({ evaluation: e, name, timeZone, refIso }: { evaluation: SiteEvaluation; name: string; timeZone: string; refIso: string }) {
  const c = chanceDisplay(e.p, e.pLow, e.pHigh);
  const leave = e.leaveBy ? formatTime(e.leaveBy, timeZone, 5, refIso) : null;
  const look = e.window ? formatTimeRange(e.window.start, e.window.end, timeZone, refIso) : null;
  return (
    <div className="collapsed">
      <div className="collapsed__row collapsed__eyebrow">
        <StateLabel state={e.state} />
        <ExperimentalTag />
      </div>
      <div className="collapsed__row collapsed__main">
        <span className="collapsed__place">{name}</span>
        <span className="chance num" aria-label={`Sighting chance ${c.spoken}`}>
          <span className="chance__point">{c.point}</span>
          <span className="chance__detail">{c.detail}</span>
        </span>
      </div>
      <div className="collapsed__row collapsed__times num">
        <span>{leave && look ? `Leave ${leave} · Look ${look}` : 'No viewing window in this data'}</span>
      </div>
    </div>
  );
}

/** Same rows and heights as CollapsedSummary, for first load. */
export function CollapsedSkeleton() {
  return (
    <div className="collapsed" aria-busy="true" aria-label="Loading">
      <div className="collapsed__row"><span className="skel" style={{ width: '46%' }} /></div>
      <div className="collapsed__row collapsed__main"><span className="skel skel--lg" style={{ width: '58%' }} /></div>
      <div className="collapsed__row"><span className="skel" style={{ width: '72%' }} /></div>
    </div>
  );
}

/** Calm, fixed-layout message for quiet, monitoring, can't tell, stale, no data and errors. */
export function CollapsedMessage({ eyebrow, title, body, color }: { eyebrow: string; title: string; body: string; color?: string }) {
  return (
    <div className="collapsed collapsed--msg" role="status">
      <div className="collapsed__row collapsed__eyebrow" style={{ color: color ?? 'var(--ink-mid)' }}>{eyebrow}</div>
      <div className="collapsed__row collapsed__main"><span className="collapsed__place">{title}</span></div>
      <p className="collapsed__headline collapsed__headline--sub">{body}</p>
    </div>
  );
}
