// The report as one self-contained HTML page: inline CSS and SVG, no scripts, no external assets.
import type { Interval } from './bootstrap.ts';
import type { ReliabilityBin } from './scores.ts';
import type { ReportCell, VerificationReport } from './report.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const num = (x: number | null, d = 3) => (x === null ? '—' : x.toFixed(d));
const ci = (c: Interval) => (c.lo === null || c.hi === null ? '—' : `[${num(c.lo)}, ${num(c.hi)}]${c.failed ? ` (${c.failed}/${c.resamples} resamples failed)` : ''}`);

/** Reliability diagram: observed frequency against mean forecast per bin, dot area ∝ count, diagonal = perfect. */
export function reliabilitySvg(bins: readonly ReliabilityBin[], label: string): string {
  const S = 200, P = 28, W = S - 2 * P;
  const x = (v: number) => (P + v * W).toFixed(1), y = (v: number) => (S - P - v * W).toFixed(1);
  const maxN = Math.max(1, ...bins.map((b) => b.n));
  const dots = bins.filter((b) => b.n > 0).map((b) =>
    `<circle cx="${x(b.meanForecast!)}" cy="${y(b.observedFreq!)}" r="${(2 + 6 * Math.sqrt(b.n / maxN)).toFixed(1)}" fill="#2563eb" fill-opacity="0.7"><title>${b.lo.toFixed(1)}–${b.hi.toFixed(1)}: n=${b.n}</title></circle>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" role="img" aria-label="${esc(label)}">`
    + `<rect x="${P}" y="${P}" width="${W}" height="${W}" fill="none" stroke="#999"/>`
    + `<line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="#999" stroke-dasharray="4 3"/>${dots}`
    + `<text x="${S / 2}" y="${S - 6}" font-size="10" text-anchor="middle">forecast</text>`
    + `<text x="10" y="${S / 2}" font-size="10" text-anchor="middle" transform="rotate(-90 10 ${S / 2})">observed</text>`
    + `<text x="${x(0)}" y="${S - P + 12}" font-size="9" text-anchor="middle">0</text><text x="${x(1)}" y="${S - P + 12}" font-size="9" text-anchor="middle">1</text></svg>`;
}

function cellHtml(c: ReportCell): string {
  const title = `${c.component} · ${c.leadBin} · ${c.stream}`;
  if (!c.scores) return `<section><h3>${esc(title)}</h3><p class="empty">${esc(c.note ?? '')}</p></section>`;
  const s = c.scores;
  const fit = s.fit.ok ? `slope ${num(s.fit.slope)} ${ci(s.ci.slope)}, intercept ${num(s.fit.intercept)} ${ci(s.ci.intercept)}` : `fit failed: ${s.fit.reason} (${s.fit.detail})`;
  const sw = c.switch ? (c.switch.pass ? '<p class="pass">Calibrated switch: all criteria met</p>' : `<p>Calibrated switch: not met</p><ul>${c.switch.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`) : '';
  return `<section><h3>${esc(title)}</h3>${c.note ? `<p class="note">${esc(c.note)}</p>` : ''}`
    + `<p><b>n = ${s.n}</b> evaluations over <b>${s.nights}</b> nights (${s.eventNights} event nights); base rate ${num(s.baseRate)}</p>`
    + `<table><tr><th>Brier</th><td>${num(s.brier)} ${ci(s.ci.brier)}</td></tr><tr><th>BSS</th><td>${num(s.bss)} ${ci(s.ci.bss)}</td></tr>`
    + `<tr><th>Log loss</th><td>${num(s.logLoss)}</td></tr><tr><th>Reliability</th><td>${esc(fit)}</td></tr><tr><th>ROC AUC</th><td>${num(s.auc)} ${ci(s.ci.auc)}</td></tr></table>`
    + reliabilitySvg(s.reliability, `Reliability diagram, ${title}`)
    + `<table class="bins"><tr><th>bin</th><th>n</th><th>mean forecast</th><th>observed</th></tr>${s.reliability.map((b) => `<tr><td>${b.lo.toFixed(1)}–${b.hi.toFixed(1)}</td><td>${b.n}</td><td>${num(b.meanForecast)}</td><td>${num(b.observedFreq)}</td></tr>`).join('')}</table>`
    + `${sw}</section>`;
}

export function renderReportHtml(r: VerificationReport): string {
  const total = (stream: string, comp: string) => r.cells.filter((c) => c.stream === stream && c.component === comp).reduce((s, c) => s + c.n, 0);
  const k = r.counts;
  const sizes = ['definitive', 'provisional'].map((st) => `<li>${st} truth: activity <b>${total(st, 'activity')}</b>, sky <b>${total(st, 'sky')}</b> scored evaluations</li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>Aurora verification ${esc(r.generatedAt.slice(0, 10))}</title><style>body{font:14px/1.45 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:16px;color:#111;background:#fff}`
    + `section{border-top:1px solid #ddd;padding:8px 0}table{border-collapse:collapse;margin:6px 0}th,td{padding:2px 8px;text-align:left;border-bottom:1px solid #eee}.empty,.note{color:#666}.pass{color:#166534}</style></head><body>`
    + `<h1>Forecast verification</h1><p>Generated ${esc(r.generatedAt)}. Component verification of the systematic forecast log (methodology §12.2). Experimental: nothing here changes the app.</p>`
    + (r.notes.length ? `<h2>Truth</h2><ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '')
    + `<h2>Sample size</h2><ul>${sizes}<li>log lines ${k.lines}: ${k.duplicates} duplicates, ${k.cantTell} Can't tell, ${k.nullComponents} without components, ${k.errorLines} error lines, ${k.malformed} malformed, ${k.outsideLeadBins} outside the lead bins</li>`
    + `<li>not yet matured (truth does not cover the window): activity ${k.activity.immature}, sky ${k.sky.immature}; sky darkness unknown: ${k.sky.darknessUnknown}; unusable truth values: ${k.badTruth}</li></ul>`
    + `<p>BSS reference: ${esc(r.reference)}. 95% intervals: percentile block bootstrap by ${r.bootstrap.unit}, ${r.bootstrap.resamples} resamples, seed ${r.bootstrap.seed}. Event night: ${esc(r.eventNightDefinition)}</p>`
    + r.cells.map(cellHtml).join('') + `</body></html>`;
}
