// The Worker's crons live in two places: wrangler.jsonc (what Cloudflare fires) and CRONS in scheduled.ts
// (what the dispatcher expects). If they drift, a section silently stops refreshing.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CRONS } from '../apps/worker/src/scheduled.ts';

describe('apps/worker/wrangler.jsonc', () => {
  it('declares exactly the crons the dispatcher handles', () => {
    const cfg = readFileSync(new URL('../apps/worker/wrangler.jsonc', import.meta.url), 'utf8');
    const crons = /"crons":\s*(\[[^\]]*\])/.exec(cfg);
    expect(crons).not.toBeNull();
    expect(JSON.parse(crons![1]!)).toEqual(Object.values(CRONS));
  });
});
