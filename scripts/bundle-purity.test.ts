// @aurora/bundle and the provider parsers run on the phone (browser / Web Worker): nothing they import,
// directly or through another module, may be a Node built-in. (packages/bundle's tsconfig has no Node
// types, so typecheck catches this too; this test also covers dynamic imports and plain-JS deps.)
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, resolve } from 'node:path';
import { expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
const isNode = (s: string) => s.startsWith('node:') || builtinModules.includes(s.split('/')[0]!);

/** Every module reachable from `entry` through relative imports, with every bare import it makes. */
export function importGraph(entry: string): { files: string[]; offending: string[] } {
  const seen = new Set<string>();
  const offending: string[] = [];
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(SPEC)) {
      if (spec!.startsWith('.')) walk(resolve(dirname(file), spec!));
      else if (isNode(spec!)) offending.push(`${file.slice(ROOT.length + 1)} imports ${spec}`);
    }
  };
  walk(entry);
  return { files: [...seen], offending };
}

it.each(['packages/bundle/src/index.ts', 'packages/providers/src/index.ts'])('%s pulls in no Node built-ins', (entry) => {
  const g = importGraph(resolve(ROOT, entry));
  expect(g.files.length).toBeGreaterThan(3);
  expect(g.offending).toEqual([]);
});
