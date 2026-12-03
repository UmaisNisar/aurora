// The add-only guard of the two workflows that publish to forecast-log (forecast-log.yml, verify.yml). Plain Node, no
// imports beyond node:, so the publish job runs it without npm; it fetches this file at the run's own commit.
//   node add-only-guard.mjs incoming <dir> <path regex>
//     Before copying a build artifact into the branch checkout: exits 1 unless every entry under <dir> is a regular
//     file or folder, no name starts with "." (no .git, .gitattributes, …) and every file path matches the regex.
//   node add-only-guard.mjs
//     Inside the checkout after `git add -A`: exits 1 when the staged changes are anything but new files (no edit,
//     delete, rename, type or mode change of a run, truth or report file).
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const bad = [];
if (process.argv[2] === 'incoming') {
  const [dir, pattern] = process.argv.slice(3);
  const allowed = new RegExp(pattern);
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name;
      const st = lstatSync(join(dir, path));
      if (name.startsWith('.') || !(st.isFile() || st.isDirectory())) bad.push(`not allowed\t${path}`);
      else if (st.isDirectory()) walk(path);
      else if (!allowed.test(path)) bad.push(`unexpected path\t${path}`);
    }
  };
  walk('');
} else {
  const staged = execFileSync('git', ['-c', 'core.fsmonitor=false', 'diff', '--cached', '--name-status', '--no-renames', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  for (let i = 0; i < staged.length; i += 2) if (staged[i] !== 'A') bad.push(`${staged[i]}\t${staged[i + 1]}`);
}
if (bad.length) {
  console.log('::error::Refusing to publish: only new run, truth or report files may be added to forecast-log.');
  console.log(bad.join('\n'));
  process.exitCode = 1;
}
