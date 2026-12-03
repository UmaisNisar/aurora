// The verification report: matched pairs → one cell per stream × component × lead bin. Pure; the caller passes
// the generation time and writes the JSON and HTML wherever it likes.
import type { BootstrapOptions } from './bootstrap.ts';
import { BOOTSTRAP_DEFAULTS } from './bootstrap.ts';
import { calibratedSwitch, scoreSample, SAMPLE_CLIMATOLOGY, type SampleScores, type SwitchResult } from './calibration.ts';
import { LEAD_BINS, type Component, type LeadBin, type MatchCounts, type MatchedPair } from './match.ts';

export type Stream = 'definitive' | 'provisional';
export const EMPTY_NOTE = 'no matured records yet';

export interface ReportCell {
  stream: Stream;
  component: Component;
  leadBin: LeadBin;
  n: number;
  nights: number;
  /** null when the bin is empty: then `note` says so. */
  scores: SampleScores | null;
  /** The §12.3 switch: definitive stream only; null for provisional truth and for an empty bin. */
  switch: SwitchResult | null;
  note: string | null;
}

export interface VerificationReport {
  generatedAt: string;
  reference: string;
  bootstrap: { resamples: number; seed: number; level: number; unit: 'night' };
  eventNightDefinition: string;
  /** What the truth is and what it cannot check (the caller states it, e.g. "visibility is not verified"). */
  notes: string[];
  counts: MatchCounts;
  cells: ReportCell[];
}

export const EVENT_NIGHT_DEFINITION =
  'A night (the local date of the window start minus 12 h, America/Toronto; both windows of an evening and all sites share it) ' +
  'with at least one observed event (outcome 1) among the scored evaluations of that component and lead bin.';

const COMPONENTS: readonly Component[] = ['activity', 'sky'];
const STREAMS: readonly Stream[] = ['definitive', 'provisional'];

export function buildReport(match: { pairs: readonly MatchedPair[]; counts: MatchCounts }, opts: BootstrapOptions & { generatedAt: string; notes?: readonly string[] }): VerificationReport {
  const boot = { resamples: opts.resamples ?? BOOTSTRAP_DEFAULTS.resamples, seed: opts.seed ?? BOOTSTRAP_DEFAULTS.seed, level: opts.level ?? BOOTSTRAP_DEFAULTS.level };
  const cells: ReportCell[] = [];
  for (const stream of STREAMS) for (const component of COMPONENTS) for (const { id: leadBin } of LEAD_BINS) {
    const sample = match.pairs.filter((x) => x.component === component && x.leadBin === leadBin && x.provisional === (stream === 'provisional'));
    const nights = new Set(sample.map((x) => x.night)).size;
    if (sample.length === 0) { cells.push({ stream, component, leadBin, n: 0, nights: 0, scores: null, switch: null, note: EMPTY_NOTE }); continue; }
    const scores = scoreSample(sample, boot);
    cells.push({
      stream, component, leadBin, n: sample.length, nights, scores,
      switch: stream === 'definitive' ? calibratedSwitch(scores) : null,
      note: stream === 'provisional' ? 'provisional truth: reported for information, never used for the Calibrated switch' : null,
    });
  }
  return { generatedAt: opts.generatedAt, reference: SAMPLE_CLIMATOLOGY.name, bootstrap: { ...boot, unit: 'night' }, eventNightDefinition: EVENT_NIGHT_DEFINITION, notes: [...(opts.notes ?? [])], counts: match.counts, cells };
}
