// Which (window, lead) pairs of the systematic forecast log (methodology §12.1) are due at an instant.
// Dependency-free on purpose: the workflow runs it before `npm ci` to skip hours with nothing due, and
// forecast-log.ts imports it, so the gate and the logger can never disagree.
// Usage: node scripts/log/due.mjs [--now <iso>]   prints the due pairs; writes due=/at= to $GITHUB_OUTPUT if set.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TIME_ZONE = 'America/Toronto';
export const LEADS_H = [1, 3, 6, 12, 24, 48];
export const TOLERANCE_MIN = 30;
/** Standard windows as local clock hours: W1 21:00–00:00 on the night's date, W2 00:00–03:00 the next morning. */
export const WINDOWS = [
  { id: 'W1', startDay: 0, startHour: 21, endDay: 1, endHour: 0 },
  { id: 'W2', startDay: 1, startHour: 0, endDay: 1, endHour: 3 },
];

const MIN = 60_000;
const HOUR = 60 * MIN;
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });

function localParts(ms) {
  const p = {};
  for (const x of fmt.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return p;
}

/** Local time minus UTC at `ms`, in ms (DST-aware, from the IANA database via Intl). */
function offsetMs(ms) {
  const p = localParts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - Math.floor(ms / MIN) * MIN;
}

/**
 * The UTC instant of a local wall-clock time; day may overflow (Date.UTC normalises it). The second pass
 * corrects for a DST change between the guess and the answer. 21:00, 00:00 and 03:00 never fall in a gap.
 */
export function localToUtcMs(year, month, day, hour) {
  const guess = Date.UTC(year, month - 1, day, hour);
  return guess - offsetMs(guess - offsetMs(guess));
}

export const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Pairs with |now − (windowStart − lead)| ≤ 30 min over the next three nights, soonest window first. */
export function duePairs(nowMs) {
  const today = localParts(nowMs);
  const out = [];
  for (let night = 0; night < 3; night++) {
    for (const w of WINDOWS) {
      const startMs = localToUtcMs(today.year, today.month, today.day + night + w.startDay, w.startHour);
      const endMs = localToUtcMs(today.year, today.month, today.day + night + w.endDay, w.endHour);
      for (const leadH of LEADS_H) {
        if (Math.abs(nowMs - (startMs - leadH * HOUR)) <= TOLERANCE_MIN * MIN) {
          out.push({ windowId: w.id, windowStart: iso(startMs), windowEnd: iso(endMs), leadH });
        }
      }
    }
  }
  return out.sort((a, b) => a.windowStart.localeCompare(b.windowStart) || a.leadH - b.leadH);
}

function main(argv) {
  const i = argv.indexOf('--now');
  const nowMs = i >= 0 ? Date.parse(argv[i + 1] ?? '') : Date.now();
  if (Number.isNaN(nowMs)) {
    console.error('--now must be an ISO time');
    return 2;
  }
  const at = iso(nowMs);
  const pairs = duePairs(nowMs);
  console.log(JSON.stringify({ at, due: pairs }));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${pairs.length > 0}\nat=${at}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
