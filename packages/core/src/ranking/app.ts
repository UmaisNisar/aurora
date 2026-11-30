// §10.2 ranking within a state, plus the whole-app state and headline (PRODUCT_SPEC §6).
import type { AppState, Bundle, SiteEvaluation, TripPrefs } from '../types/index.ts';
import { M0 } from '../method/m0.ts';
import { atLeast } from '../uncertainty/confidence.ts';
import { formatDuration } from '../geo/index.ts';
import { STATE_LABEL, rank } from './policy.ts';
import type { TierOf } from './access.ts';

/**
 * Closed-at-night sites (tier 3) always last. Otherwise state first, then access tier
 * (ranking/access.ts), then EVM / (T + 1) (worth-it per hour of driving), then p_eval, so the list
 * order agrees with `best`. The ranking key is never shown as a probability.
 */
export function rankEvaluations(evals: SiteEvaluation[], tierOf: TierOf = () => 1): SiteEvaluation[] {
  const key = (e: SiteEvaluation) => (e.evmMinutes ?? 0) / (e.drive.minutes / 60 + 1);
  const closed = (e: SiteEvaluation) => Number(tierOf(e.siteId) >= 3);
  return [...evals].sort(
    (a, b) =>
      closed(a) - closed(b) ||
      rank(b.state) - rank(a.state) ||
      tierOf(a.siteId) - tierOf(b.siteId) ||
      key(b) - key(a) ||
      (b.pEval ?? -1) - (a.pEval ?? -1) ||
      a.siteId.localeCompare(b.siteId),
  );
}

/** §10.3 alert criteria, used for the Opportunity app state. */
export function meetsAlertCriteria(e: SiteEvaluation, prefs: TripPrefs): boolean {
  const min = rank(prefs.minState) > rank('possible') ? prefs.minState : 'possible';
  return (
    rank(e.state) >= rank(min) &&
    (prefs.minPct === null || (e.pEval ?? 0) >= prefs.minPct) &&
    (e.window?.minutes ?? 0) >= prefs.minWindowMin &&
    (e.drive.minutes / 60 <= M0.longDrive.needModerateAboveH || atLeast(e.confidence.level, 'moderate')) &&
    e.overallFreshness === 'fresh'
  );
}

/** `best` comes from pickBest (never a closed-at-night site); app state and headline follow it and eligible sites only. */
export function appStateOf(ranked: SiteEvaluation[], bundle: Bundle, prefs: TripPrefs, bundleStale: string | null, best: SiteEvaluation | null, tierOf: TierOf): { appState: AppState; headline: string } {
  if (bundleStale) return { appState: 'stale', headline: `${bundleStale} Estimates are withheld until it updates.` };
  if (ranked.length === 0) return { appState: 'quiet', headline: 'No forecast sites within your maximum drive.' };
  const top = ranked[0]!;
  if (ranked.every((e) => e.state === 'cant-tell')) {
    const stale = ranked.every((e) => e.overallFreshness === 'stale');
    return stale
      ? { appState: 'stale', headline: 'Forecast inputs are out of date. Estimates are withheld until they update.' }
      : { appState: 'cant-tell', headline: `Can't tell yet: ${top.stateReasons[0] ?? 'inputs are missing'}.` };
  }
  const name = (e: SiteEvaluation) => bundle.sites.find((s) => s.id === e.siteId)?.name ?? e.siteId;
  const win = (e: SiteEvaluation) => (e.window ? `, window ${formatDuration(e.window.minutes)}` : '');
  if (best && meetsAlertCriteria(best, prefs)) return { appState: 'opportunity', headline: `${STATE_LABEL[best.state]} at ${name(best)}${win(best)}.` };
  if (best && rank(best.state) >= rank('possible')) return { appState: 'developing', headline: `${STATE_LABEL[best.state]} at ${name(best)}${win(best)}. Worth watching.` };
  // Monitoring follows the per-site §10.2 rule (forecast weight reaching kpReq in a dark slot of the
  // user's window, or a ≥ G1 watch whose stated validity covers it); no bundle-wide watch shortcut.
  if (ranked.some((e) => e.state === 'developing' && tierOf(e.siteId) < 3)) return { appState: 'monitoring', headline: 'Activity may be building. No destination in range is worth the trip yet.' };
  return { appState: 'quiet', headline: "Nothing worth a trip tonight. We're watching." };
}
