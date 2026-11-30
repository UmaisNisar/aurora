// Pure display formatting. PRODUCT_SPEC section 8: departures to 5 min. Chances: see chance.ts.

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function clockParts(date: Date, timeZone: string): { hm: string; period: string } {
  let fmt = fmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true });
    fmtCache.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(date);
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  return { hm: `${get('hour')}:${get('minute')}`, period: get('dayPeriod').toUpperCase() };
}

const dayFmt = new Map<string, Intl.DateTimeFormat>();
function dayKey(ms: number, timeZone: string): string {
  let f = dayFmt.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFmt.set(timeZone, f);
  }
  return f.format(new Date(ms));
}

/** "" when `iso` falls on the same local day as `refIso` (the app's "today"), else e.g. "May 11". */
export function dayTag(iso: string, timeZone: string, refIso?: string | null): string {
  if (!refIso) return '';
  const a = Date.parse(iso);
  const b = Date.parse(refIso);
  if (Number.isNaN(a) || Number.isNaN(b) || dayKey(a, timeZone) === dayKey(b, timeZone)) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(a));
}
const withDay = (text: string, tag: string) => (tag ? `${text} ${tag}` : text);

/**
 * "8:10 PM" in the given IANA zone. `roundMinutes` > 0 rounds down to that step (5 for departures),
 * < 0 rounds up (arrivals). With `refIso`, a date is added when it is not the same day ("1:00 AM Nov 30").
 */
export function formatTime(iso: string, timeZone: string, roundMinutes = 0, refIso?: string | null): string {
  let ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const step = Math.abs(roundMinutes) * 60_000;
  if (step > 0) ms = (roundMinutes > 0 ? Math.floor(ms / step) : Math.ceil(ms / step)) * step;
  const { hm, period } = clockParts(new Date(ms), timeZone);
  return withDay(`${hm} ${period}`, dayTag(new Date(ms).toISOString(), timeZone, refIso));
}

/** "12:30–2:30 AM", or "11:30 PM–1:00 AM" when the period changes; dated like formatTime. */
export function formatTimeRange(startIso: string, endIso: string, timeZone: string, refIso?: string | null): string {
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (Number.isNaN(s) || Number.isNaN(e)) return '—';
  const a = clockParts(new Date(s), timeZone);
  const b = clockParts(new Date(e), timeZone);
  const aDay = dayTag(startIso, timeZone, refIso);
  const bDay = dayTag(endIso, timeZone, refIso);
  if (aDay === bDay && a.period === b.period) return withDay(`${a.hm}–${b.hm} ${b.period}`, bDay);
  return `${withDay(`${a.hm} ${a.period}`, aDay === bDay ? '' : aDay)}–${withDay(`${b.hm} ${b.period}`, bDay)}`;
}

/** "45 min", "2 h", "1 h 30 min". */
export function formatDuration(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return '—';
  const m = Math.round(minutes);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

/** Data age for the status pill: "just now", "4 min ago", "3 h 10 min ago". */
export function formatAge(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return 'age unknown';
  if (minutes < 1) return 'just now';
  return `${formatDuration(minutes)} ago`;
}

export function minutesBetween(fromIso: string, toIso: string): number | null {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  return Number.isNaN(a) || Number.isNaN(b) ? null : (b - a) / 60_000;
}
