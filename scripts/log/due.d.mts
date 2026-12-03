// Types for due.mjs (kept as plain JS so the workflow can run it before `npm ci`).
export interface DuePair {
  windowId: 'W1' | 'W2';
  windowStart: string;
  windowEnd: string;
  leadH: number;
}
export const TIME_ZONE: string;
export const LEADS_H: readonly number[];
export const TOLERANCE_MIN: number;
export const WINDOWS: readonly { id: 'W1' | 'W2'; startDay: number; startHour: number; endDay: number; endHour: number }[];
export function localToUtcMs(year: number, month: number, day: number, hour: number): number;
export function iso(ms: number): string;
export function duePairs(nowMs: number): DuePair[];
