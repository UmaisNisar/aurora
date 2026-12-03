// The m0 engine: bundle + trip → per-site evaluations, ranked, with app state. Pure; `now` is a parameter.
import type {
  Bundle, DriveEstimate, EvaluationResult, FreshnessStatus, InputFreshness, MoonClass, Provenance, Site, SiteEvaluation, SkyScenario, SlotView, TripPrefs,
} from '../types/index.ts';
import { M0, byLead } from '../method/m0.ts';
import { straightLineDrive, formatDuration } from '../geo/index.ts';
import { moonIllumination, slotAstro, type SlotAstro } from '../astro/index.ts';
import { kpReqV0, lightPollutionTerm } from '../visibility/kpReq.ts';
import {
  forecastSet, kpAt, selectActivity, selectSky, skyForecastSet, disputedSlots, isClear, type ActMember, type ActRole, type ForecastSet, type SkyMember,
} from '../probability/scenarios.ts';
import { combine, dedupe, pair, sensitivityRange, setBit, words, type Pairing } from '../probability/pairing.ts';
import { activityGaps, scoreConfidence, type ConfidenceInput } from '../uncertainty/confidence.ts';
import { bundleFreshness, climatologyFreshness, isNonForecastOrigin, judgeProvenance, worstFreshness, type FreshnessKind } from '../freshness/index.ts';
import { arrivalMs, bestRuns, hoursSinceLocalNoon, leaveByMs, searchSpace, toWindow } from '../window/index.ts';
import { decideState, pEvalOf } from '../ranking/policy.ts';
import { appStateOf, rankEvaluations } from '../ranking/app.ts';
import { ACCESS_UNCONFIRMED, CLOSED_AT_NIGHT, PERMIT_REQUIRED, accessTier, pickBest, tierLookup } from '../ranking/access.ts';
import { explain } from '../explain/index.ts';

const MIN = 60_000;
const rankFresh = (s: FreshnessStatus) => ['fresh', 'aging', 'stale'].indexOf(s);
const HOUR = 60 * MIN;

/** Per-bundle work shared by every site: moon illumination, local-time lookups, provenance index. */
interface Shared {
  slotStartMs: number;
  n: number;
  slotMin: number;
  illum: Float64Array;
  localNoon: (i: number) => number;
  prov: Map<string, Provenance>;
  bundleFreshness: InputFreshness;
}

function shared(bundle: Bundle, prefs: TripPrefs, nowMs: number): Shared {
  const slotStartMs = Date.parse(bundle.slotStart);
  const slotMin = bundle.slotMinutes;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: prefs.timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' });
  const cache = new Map<number, number>();
  const localNoon = (i: number) => {
    let v = cache.get(i);
    if (v === undefined) cache.set(i, (v = hoursSinceLocalNoon(slotStartMs + i * slotMin * MIN, prefs.timeZone, fmt)));
    return v;
  };
  return {
    slotStartMs, n: bundle.slots, slotMin,
    illum: moonIllumination(slotStartMs, bundle.slots, slotMin),
    localNoon,
    prov: new Map(bundle.provenance.map((p) => [p.id, p])),
    // §11.2: live bundles are aged since issuedAt; recorded/replay bundles are judged per input.
    bundleFreshness: bundleFreshness(bundle, nowMs),
  };
}

// Freshness limits by the role an input plays; climatology (null) has no forecast age.
const ACT_KIND: Record<ActRole, FreshnessKind | null> = { gfz: 'gfz', swpc: 'swpc', persistence: 'nowcast', observed: 'gfz', clim: null };
const SKY_KIND: Record<SkyScenario['kind'], FreshnessKind | null> = { deterministic: 'cloud', ensemble: 'cloud', observed: 'cloud', climatology: null };

export function evaluateSite(bundle: Bundle, site: Site, drive: DriveEstimate, prefs: TripPrefs, now: Date): SiteEvaluation {
  return evaluateSiteWith(shared(bundle, prefs, now.getTime()), bundle, site, drive, prefs, now);
}

function evaluateSiteWith(sh: Shared, bundle: Bundle, site: Site, drive: DriveEstimate, prefs: TripPrefs, now: Date): SiteEvaluation {
  const nowMs = now.getTime();
  const { n, slotMin, slotStartMs } = sh;
  const slotMs = slotMin * MIN;
  const slotTime = (i: number) => slotStartMs + i * slotMs;
  const blockStartMs = Date.parse(bundle.blockStart);
  const blockOf = (i: number) => Math.floor((slotTime(i) - blockStartMs) / (3 * HOUR));
  const astro = slotAstro(site.lat, site.lon, slotStartMs, n, slotMin, sh.illum);
  const dark = astro.map((x) => x.dark);

  const departureMs = Math.max(nowMs, prefs.earliestDeparture ? Date.parse(prefs.earliestDeparture) : nowMs);
  const arrMs = arrivalMs(departureMs, drive.minutes);
  const ss = searchSpace({ slotStartMs, slotMin, dark, arrivalMs: arrMs, nowMs, latestLocalHour: prefs.latestLocalHour, localNoonHours: sh.localNoon });
  const eligible: number[] = [];
  for (let i = ss.first; i < ss.end; i++) if (dark[i] !== 'not-dark') eligible.push(i);
  const eligibleBlocks = [...new Set(eligible.map(blockOf))];

  // ─── Freshness (§11.2): judge each provenance in the role it plays ───
  const fresh = new Map<string, InputFreshness>();
  const judge = (id: string, kind: FreshnessKind | null): InputFreshness | null => {
    const p = sh.prov.get(id);
    if (!p) return null;
    const f = kind ? judgeProvenance(p, kind, nowMs) : climatologyFreshness(p);
    const prev = fresh.get(id);
    if (!prev || rankFresh(f.status) > rankFresh(prev.status)) fresh.set(id, f); // keep the worst role's verdict
    return f;
  };
  const ok = (f: InputFreshness | null) => f !== null && f.status !== 'stale';
  const act = selectActivity(bundle, (id, role) => ok(judge(id, ACT_KIND[role])), eligibleBlocks, nowMs);
  const sky = selectSky(site, n, (s) => ok(judge(s.provenanceId, SKY_KIND[s.kind])), eligible);

  // W, the evaluation window (§1, §8.2), starts at the first dark slot after arrival + 15 min. Regime and
  // λ use the lead to W's start: it does not depend on cloud or kpReq, which keeps p monotone in both.
  const wStartMs = ss.darkStart < n ? slotTime(ss.darkStart) : Math.max(arrMs + M0.darkAdaptMin * MIN, slotTime(Math.min(ss.first, n)));
  const searchLeadMin = (wStartMs - nowMs) / MIN;
  const regime: 'nowcast' | 'short' = searchLeadMin <= M0.nowcastMaxMin ? 'nowcast' : 'short';
  // §5.1 persistence is judged (and used) only in the nowcast regime, for slots before now + 45 min.
  const persistence = regime === 'nowcast' && act.persistence && ok(judge(act.persistence.provenanceId, 'nowcast')) ? act.persistence : null;
  const nowcastUntil = Math.min(n, Math.max(0, Math.ceil((nowMs + M0.nowcastMaxMin * MIN - slotStartMs) / slotMs)));
  const fs: ForecastSet | null = forecastSet(act, persistence, nowcastUntil);
  const skyF = skyForecastSet(sky);

  const freshness = [sh.bundleFreshness, ...fresh.values()];
  const overallFreshness = worstFreshness(freshness.map((f) => f.status));

  // ─── Slot views (filled further below when a number is produced) ───
  const views: SlotView[] = astro.map((a: SlotAstro, i) => ({
    time: new Date(slotTime(i)).toISOString(), sunAltDeg: a.sunAltDeg, dark: a.dark, moon: a.moon, moonIllum: a.moonIllum, moonAltDeg: a.moonAltDeg,
    kpReq: null, kpMedian: null, kpMin: null, kpMax: null, ceffByModel: {}, disputed: false, visibility: 0,
    afterArrival: i >= ss.first, inWindow: false, inSecondChance: false,
  }));
  const base = {
    siteId: site.id, drive, departure: new Date(departureMs).toISOString(), arrival: new Date(arrMs).toISOString(),
    freshness, overallFreshness, methodVersion: M0.methodVersion, policyVersion: M0.policyVersion, methodStatus: M0.methodStatus,
  } as const;
  const cantTell = (reason: string, flags: string[] = []): SiteEvaluation => ({
    ...base, state: 'cant-tell', uncappedState: 'cant-tell', stateReasons: [reason], caps: [], regime: searchLeadMin > M0.beyondH * 60 ? 'beyond' : regime,
    leaveBy: null, window: null, secondChance: null, leadMinutes: null, p: null, pLow: null, pHigh: null, pEval: null, evmMinutes: null, evmLow: null, evmHigh: null,
    confidence: { level: 'low', factors: [], weakest: reason, caps: [] }, slots: views,
    why: [], risks: [{ text: reason, tone: 'negative', provenanceIds: [] }], flags,
  });

  // ─── Can't tell yet: never a number from missing, stale or out-of-range inputs ───
  if (sh.bundleFreshness.status === 'stale') return cantTell(`Forecast data is ${formatDuration(sh.bundleFreshness.ageMinutes ?? 0)} old. Estimates are withheld until it updates`, ['stale-bundle']);
  if (site.mlat === null) return cantTell('The magnetic latitude of this site has not been computed', ['no-mlat']);
  if (searchLeadMin > M0.beyondH * 60) return cantTell('Too far ahead: activity forecasts do not reach that far', ['beyond']);
  if (ss.first >= n) return cantTell('You would arrive after the end of the forecast period', ['beyond-data']);
  if (ss.darkStart >= n) return cantTell('The forecast data ends before it gets dark after you arrive', ['no-dark-in-data']);
  if (!fs) return cantTell('No usable activity forecast: the inputs are missing or out of date', ['no-activity']);
  if (!skyF) return cantTell('No usable cloud forecast for this site: the inputs are missing or out of date', ['no-sky']);
  const mlat = site.mlat;

  // ─── kpReq per slot (§4) ───
  const facts = { mlat, lon: site.lon, bortleEst: site.bortleEst, openWaterNorth: site.openWaterNorth, horizonDeg: site.horizonDeg, mltOffsetH: site.mltOffsetH ?? null };
  const lpPoint = lightPollutionTerm(site.bortleEst);
  const lpCorners = site.bortleEst === null ? M0.lightPollution.unassessedCorners : [lpPoint];
  const kpReqArr = (delta: number, lp: number): Float64Array => {
    const b = kpReqV0.base(mlat, delta).kp;
    const out = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (dark[i] === 'not-dark') continue;
      const utcMsMid = slotTime(i) + slotMs / 2;
      const utcHoursMid = (utcMsMid / HOUR) % 24;
      out[i] = b === null ? Infinity : b + kpReqV0.slotPenalty(facts, { utcHoursMid, utcMsMid, dark: dark[i]!, moon: astro[i]!.moon }, lp);
    }
    return out;
  };
  const basePoint = kpReqV0.base(mlat, M0.delta);
  const reqPoint = kpReqArr(M0.delta, lpPoint);

  // ─── Pairing (§8.2) ───
  const W = words(n);
  const actMasks = (ms: ActMember[], req: Float64Array) => ms.map((m) => {
    const mask = new Uint32Array(W);
    for (const i of eligible) { const k = kpAt(m, i, blockOf(i)); if (k != null && k >= req[i]!) setBit(mask, i); }
    return mask;
  });
  const skyMasks = (ms: SkyMember[], thr: number) => ms.map((m) => {
    const mask = new Uint32Array(W);
    for (const i of eligible) if (isClear(m, i, thr)) setBit(mask, i);
    return mask;
  });
  const climActW = act.clim.map(() => 1 / act.clim.length);
  const climSkyW = sky.clim.map(() => 1 / sky.clim.length);
  const runPair = (set: ForecastSet, delta: number, lp: number, thr: number): Pairing => {
    const req = delta === M0.delta && lp === lpPoint ? reqPoint : kpReqArr(delta, lp);
    return pair(
      [dedupe(actMasks(set.members, req), set.weights), dedupe(actMasks(act.clim, req), climActW)],
      [dedupe(skyMasks(skyF.members, thr), skyF.weights), dedupe(skyMasks(sky.clim, thr), climSkyW)],
      n,
    );
  };
  const groupW = (has: boolean, l: number) => (has ? [1 - l, l] : [1, 0]);
  const hasCA = act.clim.length > 0;
  const hasCS = sky.clim.length > 0;
  const lambdas = (leadMin: number) => ({ la: byLead(M0.lambdaAct, leadMin / 60) ?? 0, ls: byLead(M0.lambdaSky, leadMin / 60) ?? 0 });

  const pr = runPair(fs, M0.delta, lpPoint, M0.clearCeffMax);
  const { la, ls } = lambdas(searchLeadMin);
  const point = combine(pr, groupW(hasCA, la), groupW(hasCS, ls), M0.presenceFraction, slotMin);
  const runs = bestRuns(point.v, ss.inSearch);
  // Confidence and the long-drive rule use the lead to the recommended window (later, so more conservative).
  const leadMin = runs.best ? (slotTime(runs.best.start) - nowMs) / MIN : searchLeadMin;

  // ─── Range (§8.3) and p_eval (§10.2) ───
  const corners: Pairing[] = [pr];
  for (const d of M0.deltaCorners) for (const thr of M0.clearCorners) for (const lp of lpCorners) corners.push(runPair(fs, d, lp, thr));
  const range = sensitivityRange({ p: point.p, corners, lambdaAct: la, lambdaSky: ls, hasClimAct: hasCA, hasClimSky: hasCS, nEff: fs.nSources, slotMin });
  const driveH = drive.minutes / 60;
  const pEval = pEvalOf(point.p, range.pLow, driveH);

  // ─── Window, second chance, leave-by (§10.1) ───
  const window = runs.best ? toWindow(runs.best, slotStartMs, slotMin) : null;
  const secondChance = runs.second ? toWindow(runs.second, slotStartMs, slotMin) : null;
  const leaveBy = window ? new Date(leaveByMs(Date.parse(window.start), drive.minutes, departureMs)).toISOString() : null;
  const focus = runs.best ? Array.from({ length: runs.best.end - runs.best.start }, (_, k) => runs.best!.start + k) : eligible;

  // ─── Developing (§10.2): forecast weight reaching kpReq in a dark slot, or a ≥ G1 watch over the night ───
  const reachMasks = actMasks(fs.members, reqPoint);
  const reaches = reachMasks.map((m) => m.some((x) => x !== 0));
  const reachShare = fs.weights.reduce((s, w, k) => s + (reaches[k] ? w : 0), 0);
  // §12.2 component verification: forecast weight (no climatology) with at least one clear dark slot after arrival.
  const skyClearShare = skyMasks(skyF.members, M0.clearCeffMax).reduce((s, m, k) => s + (m.some((x) => x !== 0) ? skyF.weights[k]! : 0), 0);
  // For the explanation, count sources (GFZ members, SWPC, persistence) over the slots each applies to.
  const sources: ActMember[] = [...(fs.persistence ? [fs.persistence] : []), ...new Map(fs.members.map((m) => [m.id.split('>').at(-1)!, m.head ? { ...m, head: undefined } : m])).values()];
  const sourceReaches = sources.filter((m) => eligible.some((i) => (m.role !== 'persistence' || i < nowcastUntil) && (kpAt(m, i, blockOf(i)) ?? -1) >= reqPoint[i]!)).length;
  const nightFrom = slotTime(ss.first);
  const nightTo = slotTime(ss.end);
  const watches = bundle.watches.filter((w) => (w.maxG ?? 0) >= 1 && w.validFrom !== null && w.validTo !== null && Date.parse(w.validFrom) < nightTo && Date.parse(w.validTo) > nightFrom);

  // ─── Confidence (§9) ───
  const det = disputedSlots(sky.det, n);
  const mid = focus[focus.length >> 1];
  const blockMid = mid !== undefined ? blockOf(mid) : -1;
  const gfzKp = fs.gfzMissing || fs.usesObserved ? [] : act.gfz.map((g) => g.kp[blockMid]).filter((x): x is number => x != null);
  const swpcKp = act.swpc?.kp[blockMid] ?? null;
  const persistenceKp = fs.persistence ? (fs.persistence.kp[blockMid] ?? fs.persistence.kp.find((x) => x != null) ?? null) : null;
  const flags: string[] = [];
  const caps: string[] = [];
  // Every provenance in a forecast or persistence role; observed/reconstructed ones are not forecasts (§15.7).
  const roleProv = (ms: { provenanceId: string; head?: { member: ActMember } }[]) =>
    [...new Set(ms.flatMap((m) => [m.provenanceId, ...(m.head ? [m.head.member.provenanceId] : [])]))].map((id) => sh.prov.get(id)).filter((p): p is Provenance => !!p);
  const actProv = roleProv(fs.members);
  const skyProv = roleProv(skyF.members);
  const reconAct = fs.usesObserved || actProv.some(isNonForecastOrigin);
  const reconSky = skyF.usesObserved || skyProv.some(isNonForecastOrigin);
  if (basePoint.outsideModelRange) { flags.push('outside-model-range'); caps.push('This site is outside the range of the visibility model'); }
  if (basePoint.kp === null) flags.push('not-reachable-by-model');
  if (fs.gfzMissing && !fs.usesObserved) { flags.push('gfz-missing'); caps.push('The GFZ activity ensemble is missing'); }
  if (reconAct) { flags.push('reconstructed-activity'); caps.push('Activity is a reconstruction of what happened, not a forecast'); }
  if (reconSky) { flags.push('reconstructed-sky'); caps.push('Sky is a reconstruction of what happened, not a forecast'); }
  if (!hasCA || !hasCS) { flags.push('no-climatology'); caps.push('No climatological baseline yet'); }
  if (site.bortleEst === null) flags.push('light-pollution-unassessed');
  if (ss.truncatedByData) flags.push('window-truncated-by-data');
  const ensUsed = skyF.members.some((m) => m.role === 'ens');
  if (ensUsed) flags.push('ens-total-cloud');
  const agedCount = freshness.filter((f) => f.status !== 'fresh').length;
  // Ensemble vs deterministic: clear share over the dark slots after arrival (the slots sky.perRun counts).
  // Like for like: the ensemble only has total cloud, so the deterministic runs are judged on total cloud here too
  // (their layered ceff would call thin high cloud clear and invent a disagreement). Detector only; p is unchanged.
  // A slot a member has no value for is left out: missing data is "can't judge", never cloudy or clear.
  const clearShare = (ms: SkyMember[]) => {
    let clear = 0;
    let of = 0;
    for (const m of ms) for (const i of eligible) { const t = m.total[i]; if (t == null || Number.isNaN(t)) continue; of++; if (t <= M0.clearCeffMax) clear++; }
    return of ? clear / of : null;
  };
  const detShares = sky.det.map((d) => clearShare([d])).filter((x): x is number => x !== null);
  const ensShare = ensUsed ? clearShare(sky.ens) : null;
  const ensVsDet = ensShare !== null && detShares.length
    ? { name: sky.ens.every((m) => m.model.startsWith('ecmwf')) ? 'ECMWF ensemble' : 'cloud ensemble', ens: ensShare, det: detShares.reduce((s, x) => s + x, 0) / detShares.length }
    : null;
  const confInput: ConfidenceInput = {
    leadH: leadMin / 60, gfzKp, swpcKp, persistenceKp, ensPresent: ensUsed, detRuns: sky.det.length, agedCount, caps,
    disputedShare: focus.length ? focus.filter((i) => det[i]).length / focus.length : 0,
    ensDetGap: ensVsDet ? Math.abs(ensVsDet.ens - ensVsDet.det) : null,
  };
  const confidence = scoreConfidence(confInput);
  // Activity disagreement is told only for forecasts: hindsight or reconstructed activity has nothing to disagree on.
  const actGaps = reconAct ? { gfzSpread: null, swpcGap: null } : activityGaps(confInput);

  // ─── State (§10.2) ───
  const policy = decideState({
    pEval, evm: point.evm, windowMin: window?.minutes ?? 0, confidence: confidence.level, driveH, leadH: leadMin / 60,
    developing: reachShare >= M0.developingActivityShare || watches.length > 0, pHigh: range.pHigh, evmHigh: range.evmHigh,
    gfzMissing: fs.gfzMissing && !fs.usesObserved, noClimatology: !hasCA || !hasCS, notReachableByModel: basePoint.kp === null,
  });

  // ─── Slot views ───
  const inWin = (r: typeof runs.best, i: number) => r !== null && i >= r.start && i < r.end;
  for (let i = 0; i < n; i++) {
    const v = views[i]!;
    const req = reqPoint[i]!;
    v.kpReq = Number.isFinite(req) ? Math.round(req * 100) / 100 : null;
    const ks = fs.members.map((m) => kpAt(m, i, blockOf(i))).filter((x): x is number => x != null).sort((a, b) => a - b);
    if (ks.length) { v.kpMin = ks[0]!; v.kpMax = ks[ks.length - 1]!; v.kpMedian = ks.length % 2 ? ks[ks.length >> 1]! : (ks[ks.length / 2 - 1]! + ks[ks.length / 2]!) / 2; }
    for (const d of [...sky.det, ...sky.observed]) { const c = d.ceff[i]!; v.ceffByModel[d.id] = Number.isNaN(c) ? null : Math.round(c); }
    v.disputed = det[i]!;
    v.visibility = ss.inSearch[i] ? point.v[i]! : 0;
    v.inWindow = inWin(runs.best, i);
    v.inSecondChance = inWin(runs.second, i);
  }

  // ─── Explanations ───
  const worstMoon = focus.reduce<MoonClass | null>((w, i) => {
    const m = astro[i]!.moon;
    const o: MoonClass[] = ['negligible', 'some', 'bright'];
    return w === null || o.indexOf(m) > o.indexOf(w) ? m : w;
  }, null);
  const typical = eligible.map((i) => reqPoint[i]!).filter(Number.isFinite).sort((a, b) => a - b);
  const { why, risks } = explain({
    mlat, kpReqTypical: typical.length ? typical[typical.length >> 1]! : basePoint.kp,
    activity: { provenanceIds: actProv.map((p) => p.id), members: sources.length, reaching: sourceReaches, usesObserved: fs.usesObserved, gfzMissing: fs.gfzMissing, ...actGaps },
    sky: {
      provenanceIds: [...new Set(skyF.members.map((m) => m.provenanceId))],
      perRun: [...sky.det, ...sky.observed].map((d) => ({ id: d.id, observed: sky.observed.includes(d), provenanceId: d.provenanceId, clear: eligible.filter((i) => isClear(d, i, M0.clearCeffMax)).length, of: eligible.length })),
      disputed: eligible.filter((i) => det[i]).length, ensUsed, usesObserved: skyF.usesObserved, ensVsDet,
    },
    window, secondChance, evm: point.evm,
    moon: worstMoon, moonIllum: mid !== undefined ? astro[mid]!.moonIllum : null,
    twilight: focus.some((i) => dark[i] === 'twilight-dark'),
    lpUnassessed: site.bortleEst === null, outsideModelRange: basePoint.outsideModelRange, notReachable: basePoint.kp === null,
    climAct: hasCA, climSky: hasCS, driveH, forecastProvenance: [...actProv, ...skyProv], dropped: [...act.dropped, ...sky.dropped],
    siteProvenanceIds: bundle.provenance.filter((p) => p.component === 'site' || p.component === 'magnetic').map((p) => p.id),
    freshness, watches, noDarkness: eligible.length === 0, truncated: ss.truncatedByData,
  });

  // Access (ranking/access.ts): reasons and risks only; p and the state are unchanged.
  const tier = accessTier(site.access.status);
  const accessNote = tier === 3 ? CLOSED_AT_NIGHT : tier === 2 ? PERMIT_REQUIRED : null;
  const stateCaps = tier === 3 ? [...policy.caps, CLOSED_AT_NIGHT] : policy.caps;
  if (tier === 1) {
    const note = site.access.status === 'check-park-rules' && site.access.note ? ` ${site.access.note}` : '';
    risks.unshift({ text: `${ACCESS_UNCONFIRMED}.${note}`, tone: 'negative', provenanceIds: [] });
  }

  return {
    ...base,
    state: policy.state,
    uncappedState: policy.policyState,
    stateReasons: [...policy.reasons, ...stateCaps, ...(tier === 2 && accessNote ? [accessNote] : [])],
    caps: stateCaps,
    regime,
    leaveBy, window, secondChance,
    leadMinutes: window ? Math.round(leadMin) : null,
    p: point.p, pLow: range.pLow, pHigh: range.pHigh, pEval,
    evmMinutes: point.evm, evmLow: range.evmLow, evmHigh: range.evmHigh,
    confidence, slots: views, why, risks, flags,
    components: { activityReachShare: reachShare, skyClearShare },
  };
}

export interface EvaluateOptions {
  /**
   * Routed drive time for a site (method 'routing', labelled with its provider), or null to use the
   * straight-line estimate. Routing never replaces a missing answer with an invented one.
   */
  drive?: (site: Site) => DriveEstimate | null;
}

export function evaluate(bundle: Bundle, prefs: TripPrefs, now: Date, opts: EvaluateOptions = {}): EvaluationResult {
  const sh = shared(bundle, prefs, now.getTime());
  const inRange: SiteEvaluation[] = [];
  const outOfRange: EvaluationResult['outOfRange'] = [];
  for (const site of bundle.sites) {
    const routed = opts.drive?.(site) ?? null;
    const drive = routed && Number.isFinite(routed.minutes) && routed.minutes >= 0 ? routed : straightLineDrive(prefs.origin, site);
    if (drive.minutes > prefs.maxDriveMin) outOfRange.push({ siteId: site.id, drive });
    else inRange.push(evaluateSiteWith(sh, bundle, site, drive, prefs, now));
  }
  const tierOf = tierLookup(bundle.sites);
  const ranked = rankEvaluations(inRange, tierOf);
  const best = pickBest(ranked, tierOf);
  const stale = sh.bundleFreshness.status === 'stale' ? `Forecast data is ${formatDuration(sh.bundleFreshness.ageMinutes ?? 0)} old.` : null;
  const { appState, headline } = appStateOf(ranked, bundle, prefs, stale, best, tierOf);
  return {
    appState, headline, referenceNow: now.toISOString(), bundleId: bundle.bundleId, bundleMode: bundle.mode,
    ranked, outOfRange, best,
  };
}
