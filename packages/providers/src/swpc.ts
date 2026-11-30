import { z } from 'zod';
import { fetchRaw } from './http.ts';
import { LICENCE, baseProvenance, readJson, toUtcIso, zodReason, type ProviderResult, type RawResponse } from './result.ts';

export const SWPC = {
  kpForecast: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json',
  kpObserved: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json',
  alerts: 'https://services.swpc.noaa.gov/products/alerts.json',
  threeDayForecast: 'https://services.swpc.noaa.gov/text/3-day-forecast.txt',
  /** Monthly archive of every alert/watch/warning (FTP only; HTTPS on this host refuses connections). */
  alertsArchive: (yyyymm: string) => `ftp://ftp.swpc.noaa.gov/pub/alerts/alerts_${yyyymm}.html`,
} as const;
const PROVIDER = 'NOAA SWPC';

// ─── Kp forecast / observed ──────────────────────────────────────────────────────────────────

const kpForecastSchema = z.array(
  z.object({
    time_tag: z.string(),
    kp: z.number(),
    observed: z.enum(['observed', 'estimated', 'predicted']),
    noaa_scale: z.string().nullable(),
  }),
);
export interface KpRow {
  time: string; // block start, ISO UTC
  kp: number;
  kind: 'observed' | 'estimated' | 'predicted';
}

/** SWPC Kp forecast JSON (list of objects since 2026). The legacy header-row array format fails loudly. */
export function parseSwpcKpForecast(raw: RawResponse): ProviderResult<KpRow[]> {
  const provenance = baseProvenance(raw, PROVIDER, 'noaa-planetary-k-index-forecast.json', LICENCE.swpc);
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: j.reason, provenance };
  if (Array.isArray(j.json) && Array.isArray(j.json[0])) return { ok: false, reason: 'legacy array format (header row); not supported', provenance };
  const parsed = kpForecastSchema.safeParse(j.json);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const value = parsed.data.map((r) => ({ time: toUtcIso(r.time_tag), kp: r.kp, kind: r.observed }));
  const predicted = value.filter((r) => r.kind === 'predicted');
  return {
    ok: true,
    value,
    provenance: { ...provenance, validFrom: predicted[0]?.time ?? null, validTo: predicted.at(-1)?.time ?? null },
  };
}

const kpObservedSchema = z.array(z.object({ time_tag: z.string(), Kp: z.number() }));

export function parseSwpcKpObserved(raw: RawResponse): ProviderResult<KpRow[]> {
  const provenance = baseProvenance(raw, PROVIDER, 'noaa-planetary-k-index.json', LICENCE.swpc);
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: j.reason, provenance };
  const parsed = kpObservedSchema.safeParse(j.json);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const value = parsed.data.map((r) => ({ time: toUtcIso(r.time_tag), kp: r.Kp, kind: 'observed' as const }));
  return { ok: true, value, provenance: { ...provenance, validFrom: value[0]?.time ?? null, validTo: value.at(-1)?.time ?? null } };
}

// ─── 3-day forecast text (only for its issue time and Kp grid) ───────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026 Nov 30 0030 UTC" → ISO. */
export function parseSwpcTime(s: string): string | null {
  const m = /(\d{4}) (\w{3}) (\d{1,2}) (\d{2})(\d{2})/.exec(s);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]!);
  if (month < 0) return null;
  return new Date(Date.UTC(Number(m[1]), month, Number(m[3]), Number(m[4]), Number(m[5]))).toISOString().replace('.000Z', 'Z');
}

export interface ThreeDayForecast {
  issuedAt: string;
  kp: { time: string; kp: number }[];
}

/** Issue time and the "NOAA Kp index breakdown" grid of 3-day-forecast.txt. */
export function parseSwpcThreeDay(raw: RawResponse): ProviderResult<ThreeDayForecast> {
  const provenance = baseProvenance(raw, PROVIDER, '3-day-forecast.txt', LICENCE.swpc);
  if (raw.status !== 200) return { ok: false, reason: `HTTP ${raw.status}`, provenance };
  const issued = /:Issued:\s*(.+)/.exec(raw.body);
  const issuedAt = issued ? parseSwpcTime(issued[1]!) : null;
  const header = /NOAA Kp index breakdown (\w{3}) (\d{1,2})-.*?(\d{4})\s*\n\s*\n?\s*(\w{3} \d{2})\s+(\w{3} \d{2})\s+(\w{3} \d{2})/.exec(raw.body);
  if (!issuedAt || !header) return { ok: false, reason: 'issue time or Kp breakdown not found', provenance };
  // The header year is the year of the last column; a December column before a January one is a year earlier.
  const year = Number(header[3]);
  const cols = [header[4]!, header[5]!, header[6]!].map((d) => d.split(' '));
  const lastMonth = cols[2]![0];
  const days = cols.map(([mon, day]) => Date.UTC(mon === 'Dec' && lastMonth === 'Jan' ? year - 1 : year, MONTHS.indexOf(mon!), Number(day)));
  const kp: { time: string; kp: number }[] = [];
  for (const line of raw.body.split('\n')) {
    const m = /^(\d{2})-\d{2}UT\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(line.trim());
    if (!m) continue;
    days.forEach((d, i) => kp.push({ time: new Date(d + Number(m[1]) * 3_600_000).toISOString().replace('.000Z', 'Z'), kp: Number(m[i + 2]) }));
  }
  kp.sort((a, b) => a.time.localeCompare(b.time));
  if (kp.length !== 24) return { ok: false, reason: `expected 24 Kp values, found ${kp.length}`, provenance };
  return { ok: true, value: { issuedAt, kp }, provenance: { ...provenance, issuedAt, issuedAtBasis: 'stated', validFrom: kp[0]!.time, validTo: kp.at(-1)!.time } };
}

// ─── Alerts, watches, warnings ───────────────────────────────────────────────────────────────

export interface SwpcMessage {
  code: string; // "WATA50", "ALTK07", ...
  issuedAt: string;
  text: string; // verbatim, line endings normalised, trimmed
  validFrom: string | null;
  validTo: string | null;
  maxG: number | null;
  /** Watches only: "Highest Storm Level Predicted by Day", one entry per UTC day (maxG null = "None (Below G1)"). */
  days: { day: string; maxG: number | null }[];
}

/** Geomagnetic products only: watches, K-index warnings/alerts, sudden impulse. */
export const isGeomagneticCode = (code: string) => /^(WATA|WARK|ALTK|WARSUD|SUMSUD)/.test(code);

/** "May 11:  G4 (Severe)   May 12:  None (Below G1)" → per-day levels; the year comes from the issue time. */
function parseDays(clean: string, issuedAt: string): SwpcMessage['days'] {
  const block = /Highest Storm Level Predicted by Day:\s*\n(.+)/.exec(clean)?.[1] ?? '';
  const issued = new Date(issuedAt);
  return [...block.matchAll(/(\w{3}) (\d{1,2}):\s+(None|G([1-5]))/g)].flatMap((m) => {
    const month = MONTHS.indexOf(m[1]!);
    if (month < 0) return [];
    const year = issued.getUTCFullYear() + (month < issued.getUTCMonth() - 6 ? 1 : 0); // Dec watch naming Jan days
    return [{ day: new Date(Date.UTC(year, month, Number(m[2]))).toISOString().slice(0, 10), maxG: m[4] ? Number(m[4]) : null }];
  });
}

/** Parse one message body. Returns null if it has no message code or issue time. */
export function parseSwpcMessage(text: string): SwpcMessage | null {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
  const code = /Space Weather Message Code:\s*(\w+)/.exec(clean)?.[1];
  const issued = /Issue Time:\s*(.+)/.exec(clean)?.[1];
  const issuedAt = issued ? parseSwpcTime(issued) : null;
  if (!code || !issuedAt) return null;
  const from = /Valid From:\s*(.+)/.exec(clean)?.[1];
  // Extended warnings replace "Valid To:" with "Now Valid Until:".
  const to = /(?:Valid To|Now Valid Until):\s*(.+)/.exec(clean)?.[1];
  const days = parseDays(clean, issuedAt);
  const levels = days.length
    ? days.map((d) => d.maxG ?? 0).filter((g) => g > 0)
    : [...clean.replace(/Below G\d/g, '').matchAll(/\bG([1-5])\b/g)].map((m) => Number(m[1]));
  return {
    code,
    issuedAt,
    text: clean,
    validFrom: from ? parseSwpcTime(from) : null,
    validTo: to ? parseSwpcTime(to) : null,
    maxG: levels.length ? Math.max(...levels) : null,
    days,
  };
}

/**
 * Validity periods for the Watch contract (one validFrom/validTo/maxG each). A watch with per-day levels
 * becomes one period per predicted UTC day; a warning keeps its stated Valid From / To (or Now Valid Until).
 * Alerts report something that already happened and get no validity.
 */
export function messagePeriods(m: SwpcMessage): { key: string; validFrom: string | null; validTo: string | null; maxG: number | null }[] {
  if (m.days.length === 0) return [{ key: '', validFrom: m.validFrom, validTo: m.validTo, maxG: m.maxG }];
  return m.days.map((d) => ({
    key: d.day,
    validFrom: `${d.day}T00:00:00Z`,
    validTo: new Date(Date.parse(`${d.day}T00:00:00Z`) + 86_400_000).toISOString().replace('.000Z', 'Z'),
    maxG: d.maxG,
  }));
}

const alertsSchema = z.array(z.object({ product_id: z.string(), issue_datetime: z.string(), message: z.string() }));

export function parseSwpcAlerts(raw: RawResponse): ProviderResult<SwpcMessage[]> {
  const provenance = baseProvenance(raw, PROVIDER, 'alerts.json', LICENCE.swpc);
  const j = readJson(raw);
  if (!j.ok) return { ok: false, reason: j.reason, provenance };
  const parsed = alertsSchema.safeParse(j.json);
  if (!parsed.success) return { ok: false, reason: zodReason(parsed.error), provenance };
  const value = parsed.data.map((m) => parseSwpcMessage(m.message)).filter((m): m is SwpcMessage => m !== null);
  return { ok: true, value, provenance };
}

/** Monthly HTML archive (ftp.swpc.noaa.gov/pub/alerts/alerts_YYYYMM.html): messages separated by <hr>. */
export function parseSwpcAlertsArchive(raw: RawResponse): ProviderResult<SwpcMessage[]> {
  const product = raw.url.split('/').at(-1) ?? 'alerts archive';
  const provenance = baseProvenance(raw, PROVIDER, product, LICENCE.swpc);
  if (raw.status !== 200) return { ok: false, reason: `HTTP ${raw.status}`, provenance };
  const value = raw.body
    .split(/<hr>/i)
    .map((chunk) =>
      parseSwpcMessage(
        chunk
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/?p>/gi, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/\n{3,}/g, '\n\n'),
      ),
    )
    .filter((m): m is SwpcMessage => m !== null);
  if (value.length === 0) return { ok: false, reason: 'no messages found', provenance };
  return { ok: true, value, provenance };
}

export const fetchSwpcKpForecast = async () => parseSwpcKpForecast(await fetchRaw(SWPC.kpForecast));
export const fetchSwpcKpObserved = async () => parseSwpcKpObserved(await fetchRaw(SWPC.kpObserved));
export const fetchSwpcAlerts = async () => parseSwpcAlerts(await fetchRaw(SWPC.alerts));
export const fetchSwpcThreeDay = async () => parseSwpcThreeDay(await fetchRaw(SWPC.threeDayForecast));
