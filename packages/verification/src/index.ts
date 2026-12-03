// @aurora/verification: pure scoring of the systematic forecast log against truth (methodology §12). No I/O.
export * from './scores.ts';
export * from './bootstrap.ts';
export * from './calibration.ts';
export * from './match.ts';
export * from './report.ts';
export { renderReportHtml, reliabilitySvg } from './html.ts';
