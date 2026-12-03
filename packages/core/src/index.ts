// Public surface of @aurora/core. Pure TypeScript: no I/O, no DOM, no fetch.
// Engine entry points: evaluate, evaluateSite, straightLineDrive, reachabilityTable (see below).
export * from './types/index.ts';

// Engine (method m1, policy-v0)
export { evaluate, evaluateSite, type EvaluateOptions } from './engine/evaluate.ts';
export { M0, byLead, type M0Config } from './method/m0.ts';
export { straightLineDrive, roundToCell, haversineKm, formatDuration } from './geo/index.ts';
export { darkClass, moonClass } from './astro/index.ts';
export { kpReqV0, lightPollutionTerm, approxMlt, type KpRequiredModel, type KpBase, type SiteFacts, type SlotContext } from './visibility/kpReq.ts';
export { roundChance } from './probability/pairing.ts';
export { effectiveCloudPct } from './probability/scenarios.ts';
export { decideState, pEvalOf, reachabilityTable, formatReachability, STATE_LABEL, type ReachabilityCell } from './ranking/policy.ts';
export { rankEvaluations, meetsAlertCriteria } from './ranking/app.ts';
export { accessTier, pickBest, CLOSED_AT_NIGHT, PERMIT_REQUIRED, ACCESS_UNCONFIRMED } from './ranking/access.ts';
export { arrivalMs, leaveByMs } from './window/index.ts';
export { OBSERVED_ACTIVITY_RISK, OBSERVED_SKY_RISK, LIGHT_POLLUTION_RISK, LONG_DRIVE_RISK } from './explain/index.ts';
// Trip (Phase 5): expedition re-evaluation, reroute, wind chill and clothing, where to look, alert threshold.
export * from './trip/index.ts';
export { judgeProvenance } from './freshness/index.ts';
