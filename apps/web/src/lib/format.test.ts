import { describe, expect, it } from 'vitest';
import { dayTag, formatAge, formatDuration, formatTime, formatTimeRange } from './format.ts';

const TO = 'America/Toronto';

describe('formatTime', () => {
  it('formats in the given IANA zone, not the machine zone', () => {
    expect(formatTime('2026-11-30T05:30:00Z', TO)).toBe('12:30 AM'); // EST, UTC-5
    expect(formatTime('2026-11-30T05:30:00Z', 'America/Regina')).toBe('11:30 PM'); // UTC-6 all year
    expect(formatTime('2026-07-01T04:00:00Z', TO)).toBe('12:00 AM'); // EDT, UTC-4
  });
  it('floors departures to 5 minutes', () => {
    expect(formatTime('2026-11-30T01:13:00Z', TO, 5)).toBe('8:10 PM');
    expect(formatTime('2026-11-30T01:15:00Z', TO, 5)).toBe('8:15 PM');
  });
  it('returns a dash for an invalid date', () => {
    expect(formatTime('not a date', TO)).toBe('—');
  });
});

describe('formatTimeRange', () => {
  it('shares the period when both ends match', () => {
    expect(formatTimeRange('2026-11-30T05:30:00Z', '2026-11-30T07:30:00Z', TO)).toBe('12:30–2:30 AM');
  });
  it('shows both periods across midnight', () => {
    expect(formatTimeRange('2026-11-30T04:30:00Z', '2026-11-30T06:00:00Z', TO)).toBe('11:30 PM–1:00 AM');
  });
});

describe("dates relative to the app's today", () => {
  const ref = '2024-05-10T21:00:00Z'; // 5:00 PM EDT, 10 May
  it('adds no date on the same local day', () => {
    expect(formatTime('2024-05-11T02:00:00Z', TO, 0, ref)).toBe('10:00 PM');
    expect(dayTag('2024-05-11T03:59:00Z', TO, ref)).toBe('');
  });
  it('dates times after local midnight, in Toronto time not UTC', () => {
    expect(formatTime('2024-05-11T04:00:00Z', TO, 0, ref)).toBe('12:00 AM May 11');
    expect(formatTimeRange('2024-05-11T02:00:00Z', '2024-05-11T08:00:00Z', TO, ref)).toBe('10:00 PM–4:00 AM May 11');
    expect(formatTimeRange('2024-05-11T05:00:00Z', '2024-05-11T07:00:00Z', TO, ref)).toBe('1:00–3:00 AM May 11');
    // Same AM/PM but different days: both ends keep their own period so it can't read as a 0-hour span.
    expect(formatTimeRange('2024-05-10T22:00:00Z', '2024-05-11T22:00:00Z', TO, ref)).toBe('6:00 PM–6:00 PM May 11');
  });
  it('rounds arrivals up and departures down', () => {
    expect(formatTime('2026-11-30T01:11:00Z', TO, -5)).toBe('8:15 PM');
    expect(formatTime('2026-11-30T01:11:00Z', TO, 5)).toBe('8:10 PM');
  });
});

describe('durations and ages', () => {
  it('formats durations', () => {
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(120)).toBe('2 h');
    expect(formatDuration(90)).toBe('1 h 30 min');
    expect(formatDuration(null)).toBe('—');
  });
  it('formats ages', () => {
    expect(formatAge(0.4)).toBe('just now');
    expect(formatAge(4)).toBe('4 min ago');
    expect(formatAge(null)).toBe('age unknown');
  });
});
