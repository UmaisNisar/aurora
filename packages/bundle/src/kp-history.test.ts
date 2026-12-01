import { describe, expect, it } from 'vitest';
import { decodeKpHistory, encodeKpHistory, type KpHistory } from './kp-history.ts';

const H = 3_600_000;
const t0 = Date.UTC(2020, 0, 1);
const sp = { provider: 'GFZ', product: 'Kp', url: 'u', retrievedAt: null, issuedAt: null, validFrom: null, validTo: null, licence: 'CC BY 4.0' };
const hist = (pairs: [number, number][]): KpHistory => ({ byTime: new Map(pairs), provenance: sp });

describe('compact Kp history', () => {
  it('round-trips exact values, keeps gaps as gaps and drops values before `from`', () => {
    const h = hist([[t0 - 3 * H, 9], [t0, 2.333], [t0 + 3 * H, 0], [t0 + 9 * H, 8.667], [t0 + 12 * H, 2.333]]);
    const f = encodeKpHistory(h, t0);
    expect(f.values).toBe('10.21'); // levels [0, 2.333, 8.667]; '.' = no value at +6 h
    const back = decodeKpHistory(JSON.parse(JSON.stringify(f)));
    expect([...back.byTime]).toEqual([[t0, 2.333], [t0 + 3 * H, 0], [t0 + 9 * H, 8.667], [t0 + 12 * H, 2.333]]);
    expect(back.provenance).toEqual(sp);
  });

  it('refuses a value off the 3-hour grid instead of moving it', () => {
    expect(() => encodeKpHistory(hist([[t0, 1], [t0 + H, 2]]), t0)).toThrow(/not on the 3-hour grid/);
  });

  it('refuses a character outside the level table', () => {
    const f = encodeKpHistory(hist([[t0, 1]]), t0);
    expect(() => decodeKpHistory({ ...f, values: 'Z' })).toThrow(/bad character/);
  });
});
