import { describe, expect, it } from 'vitest';
import { mulberry32 } from './bootstrap.ts';
import { renderReportHtml } from './html.ts';
import { matchRecords, type MatchedPair } from './match.ts';
import { buildReport, EMPTY_NOTE } from './report.ts';

const empty = matchRecords([], { kp: [], cloud: [] });

function pairs(n: number, over: Partial<MatchedPair>): MatchedPair[] {
  const rnd = mulberry32(9);
  return Array.from({ length: n }, (_, i) => {
    const p = rnd();
    return { component: 'activity', siteId: 's', windowStart: '2026-12-04T02:00:00Z', leadTargetH: 6, leadBin: '0-6h', night: `n${i % 8}`, p, o: rnd() < p ? 1 : 0, provisional: false, ...over };
  });
}

describe('report', () => {
  it('has a cell for every stream × component × lead bin, and says so when a bin is empty', () => {
    const r = buildReport(empty, { generatedAt: '2026-12-03T06:00:00Z' });
    expect(r.cells).toHaveLength(12);
    expect(r.cells.every((c) => c.n === 0 && c.scores === null && c.switch === null && c.note === EMPTY_NOTE)).toBe(true);
    expect(renderReportHtml(r)).toContain(EMPTY_NOTE);
  });

  it('scores a filled bin, applies the switch to definitive truth only', () => {
    const r = buildReport({ pairs: [...pairs(40, {}), ...pairs(10, { provisional: true })], counts: empty.counts }, { generatedAt: '2026-12-03T06:00:00Z', resamples: 100 });
    const def = r.cells.find((c) => c.stream === 'definitive' && c.component === 'activity' && c.leadBin === '0-6h')!;
    expect(def).toMatchObject({ n: 40, nights: 8, note: null });
    expect(def.scores!.reliability.reduce((s, b) => s + b.n, 0)).toBe(40);
    expect(def.switch!.pass).toBe(false);
    expect(def.switch!.reasons).toContain('evaluations 40 < 300');
    const prov = r.cells.find((c) => c.stream === 'provisional' && c.component === 'activity' && c.leadBin === '0-6h')!;
    expect(prov).toMatchObject({ n: 10, switch: null });
    expect(prov.note).toMatch(/never used for the Calibrated switch/);
    expect(r.cells.find((c) => c.stream === 'definitive' && c.component === 'sky' && c.leadBin === '0-6h')!.note).toBe(EMPTY_NOTE);
  });

  it('renders self-contained HTML: sample sizes up front, inline SVG, no scripts or external assets', () => {
    const html = renderReportHtml(buildReport({ pairs: pairs(40, {}), counts: empty.counts }, { generatedAt: '2026-12-03T06:00:00Z', resamples: 50 }));
    expect(html.indexOf('Sample size')).toBeGreaterThan(-1);
    expect(html.indexOf('Sample size')).toBeLessThan(html.indexOf('<section>'));
    expect(html).toContain('activity <b>40</b>, sky <b>0</b> scored evaluations');
    expect(html).toContain('<b>n = 40</b> evaluations over <b>8</b> nights');
    expect(html).toMatch(/<svg [^>]*>.*<circle /);
    expect(html).not.toMatch(/<script|<link|<img|src=|href=|@import|url\(/i);
  });

  it('carries the caller notes into the JSON and the page, escaped', () => {
    const r = buildReport(empty, { generatedAt: '2026-12-03T06:00:00Z', notes: ['visibility is not verified <ERA5>'] });
    expect(r.notes).toEqual(['visibility is not verified <ERA5>']);
    expect(renderReportHtml(r)).toContain('<li>visibility is not verified &lt;ERA5&gt;</li>');
  });
});
