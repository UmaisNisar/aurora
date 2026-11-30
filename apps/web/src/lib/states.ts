import type { AccessStatus, AppState, DataOrigin, RecState } from '@aurora/core';

// State colours follow aurora intensity, not traffic lights (UX_DESIGN section 6).
// "Not worth the trip" is neutral grey: a normal answer, not an error. Hex values are used by the
// map style too, so they are literal here. All pass 4.5:1 on --night-1.
export const REC_STATE_META: Record<RecState, { label: string; short: string; color: string }> = {
  'cant-tell': { label: "Can't tell yet", short: "Can't tell", color: '#8c96aa' },
  'not-worth': { label: 'Not worth the trip', short: 'Not worth it', color: '#8a93a6' },
  developing: { label: 'Conditions developing', short: 'Developing', color: '#74aeb3' },
  possible: { label: 'Possible opportunity', short: 'Possible', color: '#2bc4c9' },
  promising: { label: 'Promising opportunity', short: 'Promising', color: '#3ddbb4' },
  strong: { label: 'Strong opportunity', short: 'Strong', color: '#4cf2a0' },
  exceptional: { label: 'Exceptional opportunity', short: 'Exceptional', color: '#9b7bff' },
};

export type ShellState = AppState | 'no-data' | 'loading' | 'error';

export const APP_STATE_META: Record<ShellState, { label: string; color: string; pulse?: boolean }> = {
  quiet: { label: 'Quiet', color: '#5f8f95' },
  monitoring: { label: 'Monitoring', color: '#2bc4c9', pulse: true },
  developing: { label: 'Opportunity developing', color: '#3ddbb4' },
  opportunity: { label: 'Opportunity', color: '#4cf2a0' },
  stale: { label: 'Not current', color: '#ffb547' },
  'cant-tell': { label: "Can't tell", color: '#8c96aa' },
  'no-data': { label: 'No forecast data', color: '#8c96aa' },
  loading: { label: 'Loading', color: '#8c96aa' },
  error: { label: 'Data error', color: '#ff5d6c' },
};

export const ORIGIN_LABEL: Record<DataOrigin, string> = {
  live: 'Live',
  recorded: 'Recorded',
  observed: 'Observed',
  reconstructed: 'Reconstructed',
  'archived-forecast': 'Archived forecast',
  derived: 'Derived',
};

export const ACCESS_LABEL: Record<AccessStatus, string> = {
  'verified-night-access': 'Night access verified',
  'public-parking-hours-unknown': 'Public parking, hours unknown',
  'check-park-rules': 'Check park rules',
  'posted-hours-closed-at-night': 'Closed at night',
  'permit-required': 'Permit required',
  unknown: 'Access unknown',
};

/**
 * Short tags for access facts that change whether a trip makes sense (methodology §15.14). Shown in
 * list rows, on markers (visible and spoken) and in the verdict. Amber, never the only signal.
 */
export const ACCESS_TAG: Partial<Record<AccessStatus, string>> = {
  'posted-hours-closed-at-night': 'Closed at night · not recommended',
  'permit-required': 'Permit needed',
};
/** Marker-sized versions of ACCESS_TAG. */
export const ACCESS_TAG_SHORT: Partial<Record<AccessStatus, string>> = {
  'posted-hours-closed-at-night': 'Closed at night',
  'permit-required': 'Permit needed',
};
