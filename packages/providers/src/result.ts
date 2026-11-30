import type { Provenance } from '../../core/src/types/index.ts';

/** Provenance as an adapter knows it. The bundle builder adds `id`, `component` and `origin`. */
export type SourceProvenance = Omit<Provenance, 'id' | 'component' | 'origin'>;

export type ProviderResult<T> =
  | { ok: true; value: T; provenance: SourceProvenance }
  | { ok: false; reason: string; provenance: SourceProvenance };

/** One HTTP response, kept verbatim so it can be saved and parsed again offline. */
export interface RawResponse {
  url: string;
  /** Form body for POST requests (Open-Meteo batches); null for GET. */
  requestBody: string | null;
  status: number;
  retrievedAt: string;
  headers: Record<string, string>;
  body: string;
}

export const LICENCE = {
  swpc: 'US Gov (presumed public domain)',
  gfzIndex: 'CC BY 4.0',
  gfzForecast: 'No licence stated; provided "as-is" by GFZ',
  openMeteo: 'CC BY 4.0 (Open-Meteo non-commercial free tier)',
} as const;

export function baseProvenance(raw: RawResponse, provider: string, product: string, licence: string): SourceProvenance {
  return { provider, product, url: raw.url, retrievedAt: raw.retrievedAt, issuedAt: null, validFrom: null, validTo: null, licence };
}

/** Shared "status, then JSON, then schema" front half of every JSON adapter. */
export function readJson(raw: RawResponse): { ok: true; json: unknown } | { ok: false; reason: string } {
  if (raw.status !== 200) return { ok: false, reason: `HTTP ${raw.status}` };
  try {
    return { ok: true, json: JSON.parse(raw.body) };
  } catch {
    return { ok: false, reason: 'response is not valid JSON' };
  }
}

/** First zod issue as a short string (paths only, never values). */
export function zodReason(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  return issue ? `schema mismatch at ${issue.path.map(String).join('.') || '(root)'}: ${issue.message}` : 'schema mismatch';
}

/** "2026-11-30T02:00:00" or "2026-11-30T02:00" (UTC without zone) → "2026-11-30T02:00:00Z". */
export function toUtcIso(t: string): string {
  const s = t.trim().replace(' ', 'T');
  const withSeconds = /T\d\d:\d\d$/.test(s) ? `${s}:00` : s;
  const noFraction = withSeconds.replace(/\.\d+/, '');
  return noFraction.endsWith('Z') ? noFraction : `${noFraction}Z`;
}
