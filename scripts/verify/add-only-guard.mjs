// Run inside a checkout of the forecast-log branch after `git add -A`. Exits 1, listing them, when the staged changes
// are anything but new files (no edit, delete, rename, type or mode change of a run, truth or report file); else 0.
// Plain Node with no imports beyond node:, so the workflow can run it before or without npm ci.
import { execFileSync } from 'node:child_process';

const staged = execFileSync('git', ['diff', '--cached', '--name-status', '--no-renames', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const bad = [];
for (let i = 0; i < staged.length; i += 2) if (staged[i] !== 'A') bad.push(`${staged[i]}\t${staged[i + 1]}`);
if (bad.length) {
  console.log('::error::Refusing to commit: only new files may be added to forecast-log.');
  console.log(bad.join('\n'));
  process.exitCode = 1;
}
