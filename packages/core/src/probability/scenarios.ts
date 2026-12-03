// §5 activity scenarios and §6 sky scenarios: selection, effective cloud and forecast weights.
import type { Bundle, Site, SkyScenario } from '../types/index.ts';
import { M0 } from '../method/m0.ts';

export type ActRole = 'gfz' | 'swpc' | 'persistence' | 'observed' | 'clim';
export interface ActMember {
  id: string;
  role: ActRole;
  kp: (number | null)[]; // per 3-h block
  provenanceId: string;
  /** Nowcast trajectories: before slot `until`, the persistence member's Kp applies instead. */
  head?: { member: ActMember; until: number };
}

/** The Kp a member gives for slot `i` (in block `block`). */
export const kpAt = (m: ActMember, i: number, block: number): number | null =>
  (m.head && i < m.head.until ? m.head.member : m).kp[block] ?? null;

export interface Dropped {
  id: string;
  provenanceId: string;
  reason: 'not-in-method' | 'missing-or-stale' | 'no-values';
}

export interface ActivitySelection {
  gfz: ActMember[];
  swpc: ActMember | null;
  /** Candidate only: the engine judges its freshness when the nowcast regime actually uses it. */
  persistence: ActMember | null;
  observed: ActMember[];
  clim: ActMember[];
  dropped: Dropped[];
}

/** `usable(provenanceId, role)` is false when the provenance is missing or past its hard limit in that role. */
export function selectActivity(
  bundle: Bundle,
  usable: (provenanceId: string, role: ActRole) => boolean,
  eligibleBlocks: number[],
  nowMs: number,
): ActivitySelection {
  const sel: ActivitySelection = { gfz: [], swpc: null, persistence: null, observed: [], clim: [], dropped: [] };
  const hasData = (kp: (number | null)[]) => eligibleBlocks.length === 0 || eligibleBlocks.some((b) => kp[b] != null);
  for (const s of bundle.activity.scenarios) {
    const role: ActRole | null =
      s.kind === 'climatology' ? 'clim'
      : s.kind === 'observed' ? 'observed'
      : s.kind === 'persistence' ? 'persistence'
      : s.source === 'gfz-ensemble' ? 'gfz'
      : s.source === 'swpc-3day' ? 'swpc'
      : null;
    const drop = (reason: Dropped['reason']) => sel.dropped.push({ id: s.id, provenanceId: s.provenanceId, reason });
    if (role === null) { drop('not-in-method'); continue; }
    const m: ActMember = { id: s.id, role, kp: s.kp3h, provenanceId: s.provenanceId };
    if (role === 'persistence') { sel.persistence ??= m; continue; }
    if (!usable(s.provenanceId, role)) { drop('missing-or-stale'); continue; }
    if (!hasData(s.kp3h)) { drop('no-values'); continue; }
    if (role === 'gfz') sel.gfz.push(m);
    else if (role === 'swpc') sel.swpc ??= m;
    else if (role === 'observed') sel.observed.push(m);
    else sel.clim.push(m);
  }
  // §5.1 nowcast persistence: the latest observed Hp30/Kp held constant, if no explicit scenario exists.
  // `time` is the start of the observed interval; its value is only known once the interval has
  // ended, so age is measured from the interval END (Hp30: +30 min, Kp: +3 h).
  const last = bundle.activity.observedRecent.at(-1);
  const endMs = last ? Date.parse(last.time) + (last.index === 'Hp30' ? 30 : 180) * 60_000 : NaN;
  if (!sel.persistence && last && Number.isFinite(endMs) && endMs <= nowMs + 60_000 && nowMs - endMs <= M0.freshness.nowcast[1] * 60_000) {
    sel.persistence = { id: `persistence-${last.index}`, role: 'persistence', kp: new Array<number>(bundle.blocks).fill(last.kp), provenanceId: last.provenanceId };
  }
  return sel;
}

export interface ForecastSet {
  members: ActMember[];
  weights: number[]; // sum to 1 within the forecast group
  /** Distinct forecast sources used (GFZ members, SWPC, persistence): n_eff for the range (§8.3). */
  nSources: number;
  gfzMissing: boolean;
  usesObserved: boolean;
  persistence: ActMember | null;
}

/**
 * §5.1 forecast weights; §5.2 GFZ missing → SWPC is the only forecast member.
 * Nowcast (`persistence` given): persistence applies only to slots before `nowcastUntil` (now + 45 min).
 * Trajectories stay coherent and match both regimes' per-slot weights: each short-range member X keeps
 * its nowcast weight w_now(X) as itself, and persistence continues into X with w_short(X) − w_now(X).
 */
export function forecastSet(sel: ActivitySelection, persistence: ActMember | null = null, nowcastUntil = 0): ForecastSet | null {
  // Replays: when no forecast members exist, observed activity is one deterministic member.
  if (sel.gfz.length === 0 && !sel.swpc && sel.observed.length > 0) {
    return { members: sel.observed, weights: sel.observed.map(() => 1 / sel.observed.length), nSources: sel.observed.length, gfzMissing: false, usesObserved: true, persistence: null };
  }
  const nG = sel.gfz.length;
  const short: ActMember[] = [...sel.gfz, ...(sel.swpc ? [sel.swpc] : [])];
  if (short.length === 0) return null;
  const wShort = short.map((m) =>
    m.role === 'gfz' ? (sel.swpc ? M0.short.gfzTotal : 1) / nG : nG > 0 ? M0.short.swpc : 1);
  const base = { gfzMissing: nG === 0, usesObserved: false };
  if (!persistence) return { members: short, weights: wShort, nSources: short.length, ...base, persistence: null };
  const pw = M0.nowcast.persistence;
  const wNow = short.map((m) => (nG > 0 ? (m.role === 'gfz' ? M0.nowcast.gfzTotal / nG : 0) : 1 - pw));
  const members: ActMember[] = [];
  const weights: number[] = [];
  short.forEach((m, k) => {
    if (wNow[k]! > 0) { members.push(m); weights.push(wNow[k]!); }
    const cont = Math.max(0, wShort[k]! - wNow[k]!);
    if (cont > 0) { members.push({ ...m, id: `${persistence.id}>${m.id}`, head: { member: persistence, until: nowcastUntil } }); weights.push(cont); }
  });
  const total = weights.reduce((a, b) => a + b, 0);
  return { members, weights: weights.map((w) => w / total), nSources: short.length + 1, ...base, persistence };
}

// ─── Sky ─────────────────────────────────────────────────────────────────────────────────────

export type SkyRole = 'det' | 'ens' | 'clim' | 'observed';
export interface SkyMember {
  id: string;
  role: SkyRole;
  model: string;
  provenanceId: string;
  ceff: Float64Array; // effective cloud %, NaN = unavailable (never counts as clear)
  total: (number | null)[];
  vis: (number | null)[] | null;
}

export interface SkySelection {
  det: SkyMember[];
  ens: SkyMember[];
  clim: SkyMember[];
  observed: SkyMember[];
  dropped: Dropped[];
}

/** §6 effective cloud (%) from the three layers: high cloud counts at M0.highCloudFactor. Verification uses it too. */
export const effectiveCloudPct = (low: number, mid: number, high: number): number => Math.max(low, mid, M0.highCloudFactor * high);

/** §6 effective cloud from layers; falls back to total cloud when a layer is unavailable (conservative). */
function layeredCeff(s: SkyScenario, n: number): Float64Array {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lo = s.low?.[i];
    const mi = s.mid?.[i];
    const hi = s.high?.[i];
    const tot = s.total[i];
    if (lo != null && mi != null && hi != null) out[i] = effectiveCloudPct(lo, mi, hi);
    else out[i] = tot ?? NaN;
  }
  return out;
}

/** `usable(scenario)` is false when its provenance is missing or past its hard limit in that scenario's role. */
export function selectSky(site: Site, n: number, usable: (s: SkyScenario) => boolean, eligible: number[]): SkySelection {
  const sel: SkySelection = { det: [], ens: [], clim: [], observed: [], dropped: [] };
  const roleOf: Record<SkyScenario['kind'], SkyRole> = { deterministic: 'det', ensemble: 'ens', climatology: 'clim', observed: 'observed' };
  const ensRaw: SkyScenario[] = [];
  for (const s of site.sky.scenarios) {
    const drop = (reason: Dropped['reason']) => sel.dropped.push({ id: s.id, provenanceId: s.provenanceId, reason });
    if (!usable(s)) { drop('missing-or-stale'); continue; }
    if (eligible.length > 0 && !eligible.some((i) => s.total[i] != null)) { drop('no-values'); continue; }
    const role = roleOf[s.kind];
    if (role === 'ens') { ensRaw.push(s); continue; }
    sel[role].push({ id: s.id, role, model: s.model, provenanceId: s.provenanceId, ceff: layeredCeff(s, n), total: s.total, vis: s.visibilityM });
  }
  // §6 (m1): an ensemble member's effective cloud is its own total cloud. Total is never below the blocking layers,
  // so this is conservative where thin cirrus dominates, and it depends on nothing else, so it is monotone. The m0
  // rule scaled it by the deterministic runs' ceff/total ratio, which made more deterministic cloud clear the members.
  for (const s of ensRaw) {
    const ceff = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const t = s.total[i];
      ceff[i] = t == null ? NaN : Math.min(100, t);
    }
    sel.ens.push({ id: s.id, role: 'ens', model: s.model, provenanceId: s.provenanceId, ceff, total: s.total, vis: null });
  }
  return sel;
}

/** §6 forecast sky weights. Observed sky is one deterministic member when no forecast run exists. */
export function skyForecastSet(sel: SkySelection): { members: SkyMember[]; weights: number[]; usesObserved: boolean } | null {
  const w = M0.skyWeights;
  if (sel.det.length === 0) {
    if (sel.observed.length === 0) return null;
    return { members: sel.observed, weights: sel.observed.map(() => 1 / sel.observed.length), usesObserved: true };
  }
  const hasEns = sel.ens.length > 0;
  const detW = (hasEns ? w.withEnsDetTotal : w.noEnsDetTotal) / sel.det.length;
  const members = [...sel.det, ...(hasEns ? sel.ens : [])];
  const weights = [...sel.det.map(() => detW), ...sel.ens.map(() => w.withEnsEnsTotal / sel.ens.length)];
  return { members, weights, usesObserved: false };
}

/** §6 disputed slot: the deterministic runs differ by more than 40 points in ceff. */
export function disputedSlots(det: SkyMember[], n: number): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < n; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of det) {
      const c = d.ceff[i]!;
      if (Number.isNaN(c)) continue;
      lo = Math.min(lo, c);
      hi = Math.max(hi, c);
    }
    out.push(hi - lo > M0.disputedPoints);
  }
  return out;
}

export function isClear(m: SkyMember, i: number, thresholdPct: number): boolean {
  const c = m.ceff[i]!;
  const v = m.vis?.[i];
  return !Number.isNaN(c) && c <= thresholdPct && !(v != null && v < M0.minVisibilityM);
}
