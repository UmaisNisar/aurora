import type { Bundle } from '@aurora/core';

/**
 * Bundle check at the trust boundary. The engine reads these fields directly, so a bundle that fails
 * here is never evaluated: the UI shows the fixed-layout error state instead of numbers.
 * `reason` names the failing field for the console; `message` is what users see.
 */
export type BundleCheck = { ok: true; bundle: Bundle } | { ok: false; message: string; reason: string };

export const FORMAT_MESSAGE = 'The data file is not in the expected format.';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
export const isIsoDate = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));
const isIsoOrNull = (v: unknown) => v === null || isIsoDate(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPosInt = (v: unknown) => isNum(v) && Number.isInteger(v) && v > 0;
const isArrOf = (v: unknown, ok: (x: unknown) => boolean) => Array.isArray(v) && v.every(ok);
const isSeries = (v: unknown) => isArrOf(v, (x) => x === null || isNum(x));

/** Returns the name of the first failing check, or null when everything holds. */
function firstFailure(checks: Record<string, boolean>): string | null {
  for (const [name, ok] of Object.entries(checks)) if (!ok) return name;
  return null;
}

const provenanceOk = (p: unknown) =>
  isObj(p) && isStr(p.id) && isStr(p.origin) && isStr(p.provider) && isStr(p.url) &&
  isIsoOrNull(p.retrievedAt) && isIsoOrNull(p.issuedAt) && isIsoOrNull(p.validFrom) && isIsoOrNull(p.validTo);

// Enums mirrored from scripts/lib/bundle-schema.ts (the pipeline's zod schema).
const SKY_KINDS = ['deterministic', 'ensemble', 'climatology', 'observed'];
const ACCESS_STATUSES = ['verified-night-access', 'public-parking-hours-unknown', 'check-park-rules', 'posted-hours-closed-at-night', 'permit-required', 'unknown'];

const skyOk = (s: unknown) =>
  isObj(s) && isStr(s.id) && SKY_KINDS.includes(s.kind as string) && isStr(s.provenanceId) && isSeries(s.total) &&
  [s.low, s.mid, s.high, s.visibilityM].every((x) => x === null || isSeries(x));

const siteOk = (s: unknown) =>
  isObj(s) && isStr(s.id) && isStr(s.name) && isNum(s.lat) && isNum(s.lon) && (s.mlat === null || isNum(s.mlat)) &&
  isNum(s.horizonDeg) && (s.bortleEst === null || isNum(s.bortleEst)) && Array.isArray(s.flags) &&
  isObj(s.access) && ACCESS_STATUSES.includes(s.access.status as string) && isStr(s.access.note) && s.access.note.length > 0 &&
  isIsoOrNull(s.access.checkedAt) &&
  isObj(s.sky) && isArrOf(s.sky.scenarios, skyOk);

export function validateBundle(raw: unknown): BundleCheck {
  if (!isObj(raw)) return { ok: false, message: FORMAT_MESSAGE, reason: 'not an object' };
  const a = raw.activity;
  const failed = firstFailure({
    schema: raw.schema === 1,
    bundleId: isStr(raw.bundleId),
    // Live bundles are built on this device from server snapshots (live/live.worker.ts) and checked here
    // like any file; the index never lists one (state/source.ts parseIndex drops live rows).
    mode: raw.mode === 'recorded' || raw.mode === 'replay' || raw.mode === 'live',
    label: isStr(raw.label),
    disclosure: isArrOf(raw.disclosure, isStr),
    attribution: isArrOf(raw.attribution, isStr),
    issuedAt: isIsoDate(raw.issuedAt),
    referenceNow: isIsoDate(raw.referenceNow),
    slotStart: isIsoDate(raw.slotStart),
    blockStart: isIsoDate(raw.blockStart),
    slots: isPosInt(raw.slots) && raw.slotMinutes === 30,
    blocks: isPosInt(raw.blocks),
    'activity.scenarios': isObj(a) && isArrOf(a.scenarios, (s) => isObj(s) && isStr(s.id) && isStr(s.kind) && isStr(s.provenanceId) && isSeries(s.kp3h)),
    'activity.observedRecent': isObj(a) && isArrOf(a.observedRecent, (o) => isObj(o) && isIsoDate(o.time) && isNum(o.kp) && isStr(o.provenanceId)),
    watches: isArrOf(raw.watches, (w) => isObj(w) && isStr(w.text) && isStr(w.provenanceId) && isIsoDate(w.issuedAt) && isIsoOrNull(w.validFrom) && isIsoOrNull(w.validTo)),
    sites: isArrOf(raw.sites, siteOk),
    provenance: isArrOf(raw.provenance, provenanceOk),
  });
  if (failed) return { ok: false, message: FORMAT_MESSAGE, reason: failed };
  const consistency = crossCheck(raw as unknown as Bundle);
  return consistency ? { ok: false, message: FORMAT_MESSAGE, reason: consistency } : { ok: true, bundle: raw as unknown as Bundle };
}

/** Lengths match the grids and every provenanceId resolves (as the pipeline's superRefine does). */
function crossCheck(b: Bundle): string | null {
  for (const sc of b.activity.scenarios) if (sc.kp3h.length !== b.blocks) return `activity ${sc.id}: kp3h length`;
  for (const site of b.sites) {
    for (const sc of site.sky.scenarios) {
      for (const arr of [sc.total, sc.low, sc.mid, sc.high, sc.visibilityM]) {
        if (arr && arr.length !== b.slots) return `${site.id}/${sc.id}: cloud length`;
      }
    }
  }
  const ids = new Set(b.provenance.map((p) => p.id));
  const refs = [
    ...b.activity.scenarios.map((x) => x.provenanceId),
    ...b.activity.observedRecent.map((x) => x.provenanceId),
    ...b.watches.map((x) => x.provenanceId),
    ...b.sites.flatMap((s) => s.sky.scenarios.map((x) => x.provenanceId)),
  ];
  const missing = refs.find((r) => !ids.has(r));
  return missing === undefined ? null : `unknown provenanceId ${missing}`;
}
