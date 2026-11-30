// Access-aware eligibility (owner requirement). Access never changes p or the forecast state; it only
// decides ranking order, which site may be `best`, and what the app state and headline may point to.
import type { AccessStatus, Site, SiteEvaluation } from '../types/index.ts';
import { rank } from './policy.ts';

/** 0 verified night access > 1 unknown or unconfirmed > 2 permit required > 3 posted closed at night. */
export function accessTier(status: AccessStatus): 0 | 1 | 2 | 3 {
  switch (status) {
    case 'verified-night-access': return 0;
    case 'permit-required': return 2;
    case 'posted-hours-closed-at-night': return 3;
    default: return 1; // public-parking-hours-unknown, unknown, check-park-rules
  }
}

export const CLOSED_AT_NIGHT = 'Posted hours: closed at night here — not recommended';
export const PERMIT_REQUIRED = 'Permit or registration required here';
export const ACCESS_UNCONFIRMED = 'Night access not confirmed — check before you go';

export type TierOf = (siteId: string) => number;
export const tierLookup = (sites: Site[]): TierOf => {
  const m = new Map(sites.map((s) => [s.id, accessTier(s.access.status)]));
  return (id) => m.get(id) ?? 1;
};

/**
 * `best`: never tier 3; a tier-2 site only when no tier 0–1 site has a state ≥ its own.
 * Among the rest, the highest state wins, then lower tier, then the given (ranked) order.
 */
export function pickBest(ranked: SiteEvaluation[], tierOf: TierOf): SiteEvaluation | null {
  const pool = ranked.filter((e) => e.state !== 'cant-tell'); // tier 3 is in neither sub-pool below
  const top = (xs: SiteEvaluation[]) =>
    xs.reduce<SiteEvaluation | null>((b, e) => (b === null || rank(e.state) > rank(b.state) || (rank(e.state) === rank(b.state) && tierOf(e.siteId) < tierOf(b.siteId)) ? e : b), null);
  const open = top(pool.filter((e) => tierOf(e.siteId) <= 1));
  const permit = top(pool.filter((e) => tierOf(e.siteId) === 2));
  if (permit && (!open || rank(permit.state) > rank(open.state))) return permit;
  return open;
}
