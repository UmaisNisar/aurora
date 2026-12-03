import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../lib/storage.ts';
import { loadSourceChoice, parseIndex, pickSource, saveSourceChoice, type BundleIndexEntry } from './source.ts';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}
const throwingStore: KeyValueStore = {
  getItem: () => { throw new Error('SecurityError'); },
  setItem: () => { throw new Error('QuotaExceededError'); },
};

const index: BundleIndexEntry[] = [
  { file: 'replay-2024-05-10.json', mode: 'replay', label: 'Replay May', referenceNow: '2024-05-10T21:00:00Z', summary: 's' },
  { file: 'recorded-20261130T0300Z.json', mode: 'recorded', label: 'Recorded', referenceNow: '2026-11-30T03:01:26Z', summary: 's' },
];

describe('data-source selection', () => {
  it('defaults to the recorded bundle', () => {
    expect(pickSource(index, null)?.file).toBe('recorded-20261130T0300Z.json');
  });
  it('persists the choice and restores it', () => {
    const s = memoryStore();
    expect(saveSourceChoice('replay-2024-05-10.json', s)).toBe(true);
    expect(pickSource(index, loadSourceChoice(s))?.file).toBe('replay-2024-05-10.json');
  });
  it('falls back to recorded when the saved file left the index', () => {
    const s = memoryStore();
    saveSourceChoice('replay-1999-01-01.json', s);
    expect(pickSource(index, loadSourceChoice(s))?.mode).toBe('recorded');
  });
  it('rejects unsafe stored values and survives blocked storage', () => {
    const s = memoryStore();
    s.setItem('aurora.source.v1', JSON.stringify('../../etc/passwd'));
    expect(loadSourceChoice(s)).toBeNull();
    expect(loadSourceChoice(throwingStore)).toBeNull();
    expect(saveSourceChoice('replay-2024-05-10.json', throwingStore)).toBe(false);
  });
  it('drops invalid index rows', () => {
    expect(parseIndex([...index, { file: '../x.json', mode: 'replay', label: 'x', summary: 'x', referenceNow: 'x' }, null, { file: 'y.json' }])).toEqual(index);
    expect(parseIndex({ not: 'an array' })).toEqual([]);
  });
});
