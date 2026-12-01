// Developer tool: run the m0 engine from Toronto (6 h max drive) and print a summary.
// Usage: npm run probe                         (every bundle in data/bundles)
//        npm run probe -- data/live/live-bundle.json   (any bundle files)
import { readFileSync } from 'node:fs';
import { evaluate } from '../packages/core/src/index.ts';
import type { Bundle, TripPrefs } from '../packages/core/src/index.ts';
const args = process.argv.slice(2);
const files = args.length ? args : (JSON.parse(readFileSync('data/bundles/index.json', 'utf8')) as { file: string }[]).map((e) => 'data/bundles/' + e.file);
for (const path of files) {
  const b: Bundle = JSON.parse(readFileSync(path, 'utf8'));
  const prefs: TripPrefs = { origin: { lat: 43.6532, lon: -79.3832 }, originLabel: 'Toronto', maxDriveMin: 360, minState: 'promising', minPct: null, minWindowMin: 45, earliestDeparture: null, latestLocalHour: null, timeZone: 'America/Toronto' };
  const t0 = performance.now();
  const r = evaluate(b, prefs, new Date(b.referenceNow));
  const ms = (performance.now() - t0).toFixed(0);
  console.log(`\n=== ${path.split('/').at(-1)} [${b.mode}] now=${b.referenceNow} → app=${r.appState} (${ms} ms) :: ${r.headline}`);
  const fmt = (x: number | null) => x == null ? '—' : Math.round(x * 100) + '%';
  for (const s of r.ranked.slice(0, 8)) {
    const site = b.sites.find(x => x.id === s.siteId)!;
    console.log(`${s.state.padEnd(11)} ${(s.uncappedState ?? '').padEnd(11)} ${site.name.slice(0, 34).padEnd(34)} drive ${Math.round(s.drive.minutes)}m p ${fmt(s.p)} (${fmt(s.pLow)}–${fmt(s.pHigh)}) eval ${fmt(s.pEval)} evm ${s.evmMinutes?.toFixed(0) ?? '—'} win ${s.window ? s.window.start.slice(11, 16) + '–' + s.window.end.slice(11, 16) + 'Z' : '—'} conf ${s.confidence.level}`);
    if (s === r.ranked[0]) { console.log('   reasons:', s.stateReasons.join(' | ')); console.log('   caps:', s.caps.join(' | ')); console.log('   risks:', s.risks.map(x => x.text).slice(0, 6).join(' | ')); }
  }
  const counts: Record<string, number> = {}; for (const s of r.ranked) counts[s.state] = (counts[s.state] ?? 0) + 1; console.log('   states:', JSON.stringify(counts), 'outOfRange', r.outOfRange.length);
}
