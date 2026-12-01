// Node-only fetching: fetchRaw from @aurora/providers plus FTP through the system curl (SWPC's monthly
// alert archives are FTP-only). Kept out of packages/providers so its parsers stay browser/Worker-safe.
import { execFile } from 'node:child_process';
import { fetchRaw, type FetchOptions, type RawResponse } from '../../packages/providers/src/index.ts';

export async function fetchRawNode(url: string, opts: FetchOptions = {}): Promise<RawResponse> {
  return url.startsWith('ftp://') ? fetchFtp(url, opts.timeoutMs ?? 120_000) : fetchRaw(url, opts);
}

/** Status 200 or 0 (curl gives no FTP status we keep). */
function fetchFtp(url: string, timeoutMs: number): Promise<RawResponse> {
  const retrievedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return new Promise((resolve) => {
    execFile('curl', ['-sS', '-m', String(Math.round(timeoutMs / 1000)), url], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ url, requestBody: null, status: err ? 0 : 200, retrievedAt, headers: {}, body: err ? `curl failed: ${stderr.trim()}` : stdout }),
    );
  });
}
