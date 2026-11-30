import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../lib/storage.ts';
import { safeHref } from '../lib/url.ts';
import { DEFAULT_PREFS, isStateEnabled, loadPrefs, parsePrefs, roundOrigin, savePrefs } from './prefs.ts';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe('start point privacy (rounded to ~1 km before storage)', () => {
  it('rounds to 2 decimal places', () => {
    expect(roundOrigin({ lat: 43.654321, lon: -79.387654 })).toEqual({ lat: 43.65, lon: -79.39 });
    expect(roundOrigin({ lat: -0.001, lon: 0.004 })).toEqual({ lat: 0, lon: 0 });
  });
  it('never writes the precise point to device storage', () => {
    const s = memoryStore();
    savePrefs({ ...DEFAULT_PREFS, origin: { lat: 43.654321, lon: -79.387654 }, originLabel: 'My location' }, s);
    const raw = s.data.get('aurora.prefs.v1') ?? '';
    expect(raw).not.toContain('43.654321');
    expect(JSON.parse(raw).origin).toEqual({ lat: 43.65, lon: -79.39 });
  });
  it('rounds a precise point saved by an older version when it is read back', () => {
    const s = memoryStore();
    s.setItem('aurora.prefs.v1', JSON.stringify({ origin: { lat: 46.4912345, lon: -80.9912345 } }));
    expect(loadPrefs(s).origin).toEqual({ lat: 46.49, lon: -80.99 });
    expect(parsePrefs({ origin: { lat: 'x', lon: 1 } }).origin).toBeNull();
  });
});

describe('links from bundle data', () => {
  it('allows only http(s) URLs', () => {
    expect(safeHref('https://www.ontarioparks.ca/park/x')).toBe('https://www.ontarioparks.ca/park/x');
    expect(safeHref('http://example.org/a')).toBe('http://example.org/a');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('not a url')).toBeNull();
    expect(safeHref(null)).toBeNull();
  });
});

describe('highlight threshold vs the states m0 can produce', () => {
  it('defaults to Promising, which m0 can reach', () => {
    expect(DEFAULT_PREFS.minState).toBe('promising');
    expect(isStateEnabled(DEFAULT_PREFS.minState)).toBe(true);
  });
  it('migrates a stored Strong or Exceptional (switched off until Phase 3) to Promising', () => {
    expect(isStateEnabled('strong')).toBe(false);
    expect(parsePrefs({ minState: 'strong' }).minState).toBe('promising');
    expect(parsePrefs({ minState: 'exceptional' }).minState).toBe('promising');
    expect(parsePrefs({ minState: 'possible' }).minState).toBe('possible');
  });
});
