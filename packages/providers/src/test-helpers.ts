import { readFileSync } from 'node:fs';
import type { RawResponse } from './result.ts';

/** A RawResponse built from a fixture file (trimmed real provider responses captured 2026-11-30). */
export function fixture(name: string, over: Partial<RawResponse> = {}): RawResponse {
  const body = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
  return { url: `https://example.test/${name}`, requestBody: null, status: 200, retrievedAt: '2026-11-30T02:20:00Z', headers: {}, body, ...over };
}
