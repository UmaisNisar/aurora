import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'data/**', '**/playwright-report/**', '**/test-results/**', 'pipelines/**', '**/.wrangler/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // packages/core and packages/verification are pure: no I/O, no app or provider imports, no network or DOM.
    files: ['packages/core/**/*.ts', 'packages/verification/**/*.ts'],
    languageOptions: { globals: {} },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['@aurora/providers', '@aurora/providers/*', '@aurora/web', '@aurora/web/*', '**/apps/**', '**/providers/**'], message: 'core must not depend on providers or apps.' },
          { group: ['node:*', 'fs', 'path', 'http', 'https'], message: 'core is pure: no Node I/O.' },
        ],
      }],
      'no-restricted-globals': ['error', 'fetch', 'window', 'document', 'localStorage', 'navigator', 'XMLHttpRequest'],
    },
  },
);
