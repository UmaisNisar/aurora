import { describe, expect, it } from 'vitest';
import { fastForward, isAtSite, minutesUntil, windowPhase } from './clock.ts';

const ref = Date.parse('2024-05-10T21:00:00Z'); // replay referenceNow
const win = { start: '2024-05-11T02:00:00Z', end: '2024-05-11T08:00:00Z', minutes: 360 };

describe('replay clock', () => {
  it('fast-forwards in 30-minute steps from referenceNow', () => {
    expect(new Date(fastForward(ref)).toISOString()).toBe('2024-05-10T21:30:00.000Z');
    expect(new Date(fastForward(ref, 3)).toISOString()).toBe('2024-05-10T22:30:00.000Z');
  });
  it('switches to the at-site view exactly at arrival', () => {
    expect(isAtSite(Date.parse('2024-05-10T22:44:59Z'), '2024-05-10T22:45:00Z')).toBe(false);
    expect(isAtSite(Date.parse('2024-05-10T22:45:00Z'), '2024-05-10T22:45:00Z')).toBe(true);
    expect(isAtSite(ref, 'garbage')).toBe(false);
  });
});

describe('countdown to the window', () => {
  it('counts down before the window, rounding up', () => {
    expect(windowPhase(win, ref)).toEqual({ phase: 'before', minutes: 300, text: 'Window opens in 5 h' });
    expect(windowPhase(win, ref + 30_000)).toMatchObject({ minutes: 300 }); // 4 h 59.5 min still reads 5 h
    expect(minutesUntil(win.start, Date.parse('2024-05-11T01:59:01Z'))).toBe(1);
  });
  it('reports an open window and the time left', () => {
    expect(windowPhase(win, Date.parse('2024-05-11T06:30:00Z')).text).toBe('Window open now · ends in 1 h 30 min');
  });
  it('reports an ended window', () => {
    expect(windowPhase(win, Date.parse('2024-05-11T08:20:00Z')).text).toBe('Window ended 20 min ago');
  });
  it('says so when there is no window', () => {
    expect(windowPhase(null, ref)).toEqual({ phase: 'none', text: 'No viewing window in this data' });
  });
});
