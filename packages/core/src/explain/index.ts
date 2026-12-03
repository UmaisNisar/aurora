// "Why this destination?" and "What could go wrong", built only from the inputs actually used.
import type { ExplainItem, InputFreshness, MoonClass, Provenance, TimeWindow, Watch } from '../types/index.ts';
import { formatDuration } from '../geo/index.ts';
import { M0 } from '../method/m0.ts';
import type { Dropped } from '../probability/scenarios.ts';

export const OBSERVED_ACTIVITY_RISK = 'Activity here is what actually happened, not a forecast; a real forecast would have been less certain.';
export const OBSERVED_SKY_RISK = 'Sky here is what actually happened, not a forecast; a real forecast would have been less certain.';
export const LIGHT_POLLUTION_RISK = 'Light pollution not yet assessed here';
export const LONG_DRIVE_RISK = 'Experimental estimate. Check again before you leave.';

export interface ExplainFacts {
  mlat: number;
  kpReqTypical: number | null;
  activity: {
    provenanceIds: string[];
    members: number;
    reaching: number; // forecast members that reach kpReq in a dark slot after arrival
    usesObserved: boolean;
    gfzMissing: boolean;
    /** At the window's median slot, as scored for confidence; null with hindsight data or nothing to compare. */
    gfzSpread: number | null;
    swpcGap: number | null;
  };
  sky: {
    provenanceIds: string[];
    perRun: { id: string; observed: boolean; provenanceId: string; clear: number; of: number }[];
    disputed: number;
    ensUsed: boolean;
    usesObserved: boolean;
    /** Clear shares (0–1) over the dark slots after arrival; null when the ensemble or the deterministic runs are missing. */
    ensVsDet: { name: string; ens: number; det: number } | null;
  };
  window: TimeWindow | null;
  secondChance: TimeWindow | null;
  evm: number;
  moon: MoonClass | null;
  moonIllum: number | null;
  twilight: boolean;
  lpUnassessed: boolean;
  outsideModelRange: boolean;
  notReachable: boolean;
  climAct: boolean;
  climSky: boolean;
  driveH: number;
  /** Provenance of every member used in a forecast role. */
  forecastProvenance: Provenance[];
  /** Scenarios present in the bundle but not used. */
  dropped: Dropped[];
  siteProvenanceIds: string[];
  freshness: InputFreshness[];
  watches: Watch[];
  noDarkness: boolean;
  truncated: boolean;
}

const item = (text: string, tone: ExplainItem['tone'], provenanceIds: string[] = []): ExplainItem => ({ text, tone, provenanceIds });
const kp = (x: number) => (Math.round(x * 10) / 10).toFixed(1);

export function explain(f: ExplainFacts): { why: ExplainItem[]; risks: ExplainItem[] } {
  const why: ExplainItem[] = [];
  const risks: ExplainItem[] = [];
  const a = f.activity;

  if (f.kpReqTypical !== null) {
    why.push(item(`Magnetic latitude ${f.mlat.toFixed(1)}°: aurora needs about Kp ${kp(f.kpReqTypical)} to be seen by eye here (our model, ${M0.kpReqModelId})`, 'neutral', f.siteProvenanceIds));
  }
  if (a.members > 0) {
    const share = a.reaching / a.members;
    why.push(
      a.usesObserved
        ? item(`What actually happened (hindsight, not a forecast): activity ${a.reaching > 0 ? 'reached' : 'did not reach'} that level in a dark slot after you arrive`, 'neutral', a.provenanceIds)
        : item(`${a.reaching} of ${a.members} activity forecast runs reach that level in a dark slot after you arrive`, share >= 0.5 ? 'positive' : share > 0 ? 'neutral' : 'negative', a.provenanceIds),
    );
  }
  for (const r of f.sky.perRun) {
    if (r.of === 0) continue;
    const s = r.clear / r.of;
    why.push(
      r.observed
        ? item(`What actually happened (${r.id}, hindsight${f.sky.usesObserved ? '' : ', not used in the estimate'}): clear in ${r.clear} of ${r.of} dark half-hours after arrival`, 'neutral', [r.provenanceId])
        : item(`Cloud model ${r.id}: clear in ${r.clear} of ${r.of} dark half-hours after arrival`, s >= 0.5 ? 'positive' : s > 0 ? 'neutral' : 'negative', [r.provenanceId]),
    );
  }
  if (f.window) why.push(item(`Best window ${formatDuration(f.window.minutes)}, about ${Math.round(f.evm)} min of expected visible aurora`, 'positive'));
  if (f.secondChance) why.push(item(`A second, separate chance of ${formatDuration(f.secondChance.minutes)} later in the night`, 'neutral'));
  if (f.moon === 'negligible') why.push(item('The moon will not brighten the sky in the window', 'positive'));
  for (const w of f.watches) why.push(item(`Official watch: ${w.text}`, 'neutral', [w.provenanceId]));

  // ─── What could go wrong ───
  if (a.usesObserved) risks.push(item(OBSERVED_ACTIVITY_RISK, 'negative', a.provenanceIds));
  if (f.sky.usesObserved) risks.push(item(OBSERVED_SKY_RISK, 'negative', f.sky.provenanceIds));
  for (const p of f.forecastProvenance) {
    if (p.origin !== 'observed' && p.origin !== 'reconstructed') continue;
    if ((p.component === 'activity' && a.usesObserved) || (p.component === 'sky' && f.sky.usesObserved)) continue; // already said above
    risks.push(item(`${p.provider} ${p.product} is ${p.origin} data used in place of a forecast; a real forecast would have been less certain.`, 'negative', [p.id]));
  }
  if (a.gfzMissing && !a.usesObserved) risks.push(item('The GFZ activity ensemble is missing; only the SWPC forecast is used, which has little skill beyond a day', 'negative', a.provenanceIds));
  if (a.swpcGap !== null && a.swpcGap > M0.confidence.swpcGfzMax) risks.push(item(`SWPC and GFZ activity forecasts differ by about ${kp(a.swpcGap)} Kp in the window`, 'negative', a.provenanceIds));
  if (a.gfzSpread !== null && a.gfzSpread > M0.confidence.spreadMid) risks.push(item(`The GFZ activity runs spread over ${kp(a.gfzSpread)} Kp in the window, so activity is uncertain`, 'negative', a.provenanceIds));
  if (f.sky.disputed > 0) risks.push(item(`Cloud models disagree by more than ${M0.disputedPoints} points in ${f.sky.disputed} half-hour(s) after arrival`, 'negative', f.sky.provenanceIds));
  const ed = f.sky.ensVsDet;
  if (ed && Math.abs(ed.ens - ed.det) > M0.ensDetDisagreement) {
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    risks.push(item(`The ${ed.name} is ${ed.ens < ed.det ? 'cloudier' : 'clearer'} than the main models here: ${pct(ed.ens)} vs ${pct(ed.det)} of dark half-hours clear`, 'negative', f.sky.provenanceIds));
  }
  if (f.sky.ensUsed) risks.push(item('The ensemble gives total cloud only, so thin high cloud counts as blocking there (cautious)', 'neutral', f.sky.provenanceIds));
  if (f.moon === 'bright') risks.push(item(`A bright moon (${Math.round((f.moonIllum ?? 0) * 100)}% lit) raises the activity needed`, 'negative'));
  else if (f.moon === 'some') risks.push(item('Some moonlight raises the activity needed', 'neutral'));
  if (f.twilight) risks.push(item('Part of the window is in twilight, which raises the activity needed', 'neutral'));
  if (f.lpUnassessed) risks.push(item(LIGHT_POLLUTION_RISK, 'neutral', f.siteProvenanceIds));
  if (f.outsideModelRange) risks.push(item('This site is farther north than the visibility model covers; its estimate is less reliable', 'negative', f.siteProvenanceIds));
  if (f.notReachable) risks.push(item('This site is too far south for the visibility model to reach at any activity level', 'negative', f.siteProvenanceIds));
  if (!f.climAct || !f.climSky) risks.push(item('No climatological baseline yet, so the range is wide and confidence is capped at Low', 'neutral'));
  if (f.driveH > M0.longDrive.needModerateAboveH) risks.push(item(LONG_DRIVE_RISK, 'negative'));
  if (f.noDarkness) risks.push(item('No dark sky between your arrival and your latest time', 'negative'));
  if (f.truncated) risks.push(item('The forecast data ends before the night does', 'neutral'));
  const DROP: Record<Dropped['reason'], string> = {
    'not-in-method': `are not part of method ${M0.methodVersion}`,
    'missing-or-stale': 'have missing provenance or are out of date',
    'no-values': 'have no values for the hours that matter',
  };
  for (const reason of Object.keys(DROP) as Dropped['reason'][]) {
    const ds = f.dropped.filter((d) => d.reason === reason);
    if (ds.length) risks.push(item(`${ds.length} scenario(s) not used because they ${DROP[reason]}: ${ds.slice(0, 5).map((d) => d.id).join(', ')}${ds.length > 5 ? ', …' : ''}`, 'neutral', [...new Set(ds.map((d) => d.provenanceId))]));
  }
  for (const x of f.freshness) {
    if (x.status !== 'fresh') risks.push(item(`${x.text} (${x.status === 'stale' ? 'out of date, not used' : 'aging'})`, 'negative', [x.provenanceId]));
    else if (x.ageMinutes !== null && x.ageMinutes < -5) risks.push(item(x.text, 'negative', [x.provenanceId])); // the text already says it postdates now
  }
  risks.push(item('Trees and terrain on the northern horizon are not known', 'neutral'));
  return { why: dedupeItems(why), risks: dedupeItems(risks) };
}

/** One item per text; provenance ids merged in order. */
export function dedupeItems(items: ExplainItem[]): ExplainItem[] {
  const byText = new Map<string, ExplainItem>();
  for (const it of items) {
    const e = byText.get(it.text);
    if (e) e.provenanceIds = [...new Set([...e.provenanceIds, ...it.provenanceIds])];
    else byText.set(it.text, { ...it, provenanceIds: [...it.provenanceIds] });
  }
  return [...byText.values()];
}
