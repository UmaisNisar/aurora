import { defineConfig } from 'vitest/config';

// One root runner for every workspace's unit tests. Playwright e2e lives in apps/web/e2e and is excluded.
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'apps/web/e2e/**'],
  },
});
