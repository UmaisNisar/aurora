import type { DataOrigin, FreshnessStatus, RecState } from '@aurora/core';
import { ORIGIN_LABEL, REC_STATE_META } from '../lib/states.ts';

/** State in words and colour (colour is never the only carrier). */
export function StateLabel({ state, short = false }: { state: RecState; short?: boolean }) {
  const meta = REC_STATE_META[state];
  return (
    <span className="state-label" style={{ color: meta.color }}>
      <span className="state-label__dot" style={{ background: meta.color }} aria-hidden="true" />
      {short ? meta.short : meta.label}
    </span>
  );
}

/** Part of the number, not a footnote (PRODUCT_SPEC section 3). */
export function ExperimentalTag() {
  return <span className="tag tag--exp">Experimental</span>;
}

const FRESH_LABEL: Record<FreshnessStatus, string> = { fresh: 'Fresh', aging: 'Aging', stale: 'Stale' };

export function FreshnessBadge({ status, text }: { status: FreshnessStatus; text?: string }) {
  return (
    <span className={`tag tag--${status}`} title={text}>
      {FRESH_LABEL[status]}
      {text && <span className="sr-only">: {text}</span>}
    </span>
  );
}

export function OriginBadge({ origin }: { origin: DataOrigin }) {
  return <span className={`tag tag--origin tag--${origin}`}>{ORIGIN_LABEL[origin]}</span>;
}
