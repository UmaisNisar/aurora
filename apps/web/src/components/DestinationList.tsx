import { useState } from 'react';
import type { SiteEvaluation } from '@aurora/core';
import { chanceDisplay } from '../lib/chance.ts';
import { formatTimeRange } from '../lib/format.ts';
import { driveShort } from './Briefing.tsx';
import { REC_STATE_META } from '../lib/states.ts';

export type DestinationSort = 'best' | 'closest' | 'window';
const SORTS: { id: DestinationSort; label: string }[] = [
  { id: 'best', label: 'Best' },
  { id: 'closest', label: 'Closest' },
  { id: 'window', label: 'Longest window' },
];

/** `rows` arrive ranked by the engine; "best" keeps that order. */
export function sortDestinations(rows: readonly SiteEvaluation[], sort: DestinationSort): SiteEvaluation[] {
  const out = [...rows];
  if (sort === 'closest') out.sort((a, b) => a.drive.minutes - b.drive.minutes);
  if (sort === 'window') out.sort((a, b) => (b.window?.minutes ?? -1) - (a.window?.minutes ?? -1));
  return out;
}

export interface DestinationListProps {
  rows: readonly SiteEvaluation[];
  siteName: (siteId: string) => string;
  /** Access tag for a site ("Closed at night · not recommended", "Permit needed"), or null. */
  accessTag: (siteId: string) => string | null;
  timeZone: string;
  /** The app's "today" (referenceNow): times on other days get a date. */
  refIso: string;
  sort: DestinationSort;
  onSortChange: (s: DestinationSort) => void;
  selectedId: string | null;
  onSelect: (siteId: string) => void;
  max?: number;
}

export function DestinationList({ rows, siteName, accessTag, timeZone, refIso, sort, onSortChange, selectedId, onSelect, max = 8 }: DestinationListProps) {
  const [all, setAll] = useState(false);
  const sorted = sortDestinations(rows, sort);
  const shown = all ? sorted : sorted.slice(0, max);
  return (
    <div className="dest">
      <div className="seg" role="radiogroup" aria-label="Sort destinations">
        {SORTS.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={sort === s.id} className="seg__btn" onClick={() => onSortChange(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="dest__empty">No destinations within your drive range.</p>
      ) : (
        <ol className="dest__list">
          {shown.map((r) => {
            const meta = REC_STATE_META[r.state];
            const win = r.window ? formatTimeRange(r.window.start, r.window.end, timeZone, refIso) : 'No window';
            const c = chanceDisplay(r.p, r.pLow, r.pHigh);
            const name = siteName(r.siteId);
            const tag = accessTag(r.siteId);
            const spoken = `${name}, ${meta.label}${tag ? `, ${tag}` : ''}, ${c.spoken}, ${r.window ? `window ${win}` : 'no viewing window'}, ${r.drive.label}`;
            return (
              <li key={r.siteId}>
                <button type="button" className={`dest__row${r.siteId === selectedId ? ' dest__row--sel' : ''}`} aria-label={spoken} onClick={() => onSelect(r.siteId)}>
                  <span className="dest__bar" style={{ background: meta.color }} aria-hidden="true" />
                  <span className="dest__mid" aria-hidden="true">
                    <span className="dest__name">{name}</span>
                    {tag && <span className="dest__flag">{tag}</span>}
                    <span className="dest__sub num">
                      <span style={{ color: meta.color }}>{meta.short}</span> · {win} · {driveShort(r.drive)}
                    </span>
                  </span>
                  <span className="dest__chance num" aria-hidden="true">
                    <span className="dest__pct">{c.point}</span>
                    <span className="dest__range">{c.detail}</span>
                    <span className="dest__exp">Experimental</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {sorted.length > max && (
        <button type="button" className="dest__more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `Show the best ${max}` : `Show all ${sorted.length}`}
        </button>
      )}
    </div>
  );
}
