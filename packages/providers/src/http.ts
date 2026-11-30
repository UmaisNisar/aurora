import type { RawResponse } from './result.ts';

export interface FetchOptions {
  /** Form-encoded POST body (Open-Meteo multi-location batches). */
  form?: Record<string, string>;
  /** Retries after HTTP 429 or a network error. */
  retries?: number;
  /** Total time allowed for 429 back-off; past it the 429 is returned instead of waiting (default 10 min). */
  maxWaitMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * One HTTP request, returned verbatim. Never throws for HTTP errors: the status is in the result.
 * On 429 it waits for the provider's reset (Retry-After, or Open-Meteo's X-RateLimit-Reset) and retries.
 */
export async function fetchRaw(url: string, opts: FetchOptions = {}): Promise<RawResponse> {
  if (url.startsWith('ftp://')) return fetchFtp(url, opts.timeoutMs ?? 120_000);
  const { form, retries = 3, maxWaitMs = 600_000, timeoutMs = 120_000, fetchImpl = fetch, sleep = defaultSleep } = opts;
  const requestBody = form ? new URLSearchParams(form).toString() : null;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    const retrievedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: form ? 'POST' : 'GET',
        headers: { 'user-agent': 'aurora-data-pipeline (non-commercial research)', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: requestBody ?? undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (attempt >= retries) {
        return { url, requestBody, status: 0, retrievedAt, headers: {}, body: `network error: ${(err as Error).message}` };
      }
      await sleep(5_000 * (attempt + 1));
      continue;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
    const body = await res.text();
    const wait = res.status === 429 && attempt < retries ? backoffMs(headers, attempt) : null;
    if (wait !== null && waited + wait <= maxWaitMs) {
      waited += wait;
      await sleep(wait);
      continue;
    }
    return { url, requestBody, status: res.status, retrievedAt, headers, body };
  }
}

/** Node's fetch has no FTP; SWPC's archives are FTP-only, so use the system curl (status 200 or 0). */
async function fetchFtp(url: string, timeoutMs: number): Promise<RawResponse> {
  const { execFile } = await import('node:child_process');
  const retrievedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return new Promise((resolve) => {
    execFile('curl', ['-sS', '-m', String(Math.round(timeoutMs / 1000)), url], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ url, requestBody: null, status: err ? 0 : 200, retrievedAt, headers: {}, body: err ? `curl failed: ${stderr.trim()}` : stdout }),
    );
  });
}

/** Wait time after a 429: Retry-After seconds, else until X-RateLimit-Reset (epoch s), else 61 s. */
export function backoffMs(headers: Record<string, string>, attempt: number, nowMs = Date.now()): number {
  const retryAfter = Number(headers['retry-after']);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
  const reset = Number(headers['x-ratelimit-reset']);
  if (Number.isFinite(reset) && reset * 1000 > nowMs) return reset * 1000 - nowMs + 1_000;
  return 61_000 * (attempt + 1);
}

/** Open-Meteo quota bookkeeping from response headers. */
export function rateLimitInfo(headers: Record<string, string>): { cost: number | null; remaining: number | null } {
  const num = (k: string) => (headers[k] === undefined ? null : Number(headers[k]));
  return { cost: num('x-ratelimit-cost'), remaining: num('x-ratelimit-remaining') };
}
