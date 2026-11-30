# TypeScript is pinned to 6.0.3 because typescript-eslint does not support TypeScript 7

**When this matters:** upgrading TypeScript or ESLint, or seeing `ERESOLVE` on `npm install`.

On 2026-11-29 `typescript@latest` was 7.0.2, but `typescript-eslint@8.74.0` declares a peer range of
`typescript >=4.8.4 <6.1.0`, so `npm install` failed with ERESOLVE. The root pins `typescript@6.0.3`,
the newest release under 6.1.0.
- Don't install TS 7 in a workspace, and don't use `--force` or `--legacy-peer-deps` to get past
  this.
- Revisit when `npm view typescript-eslint peerDependencies` allows 7.

Related, harmless: npm 11 blocks dependency install scripts by default (`npm warn install-scripts`
for esbuild's postinstall). tsx, Vite and vitest all work without it.

**How we found out:** Phase 1 scaffold, 2026-11-29, from the ERESOLVE output. The install with 6.0.3
then passed typecheck and lint.
