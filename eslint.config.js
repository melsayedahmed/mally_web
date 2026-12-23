import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // apps/mobile/android|ios: native projects (and the web build Capacitor copies into them).
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**', 'apps/api/data/**', '.vercel/**', 'apps/mobile/android/**', 'apps/mobile/ios/**', 'marketing/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2023, globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Money must never go through float math: forbid parseFloat / Number.parseFloat / toFixed on raw numbers
    // in the domain and API layers. The Money class is the only gateway.
    files: ['packages/shared/src/**/*.ts', 'apps/api/src/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'parseFloat', message: 'Use Money / FinanceDecimal for financial values.' }],
      'no-restricted-properties': [
        'error',
        { object: 'Number', property: 'parseFloat', message: 'Use Money / FinanceDecimal for financial values.' },
        { object: 'Math', property: 'round', message: 'Use Money.fromDecimal / FinanceDecimal rounding.' },
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ['apps/web/sw/**/*.js'],
    languageOptions: { globals: { ...globals.serviceworker, __VERSION__: 'readonly', __PRECACHE__: 'readonly' } },
  },
  {
    files: ['**/test/**/*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['apps/api/src/db/migrate-cli.ts', 'apps/api/src/db/migrate-job.ts', 'apps/api/src/db/mfa-reset-cli.ts', 'apps/api/src/db/stock-rewards-backfill-cli.ts', 'apps/api/src/db/xp-backfill-cli.ts', 'scripts/docs/check.ts', 'scripts/docs/capture.ts', 'scripts/docs/review.ts', 'scripts/docs/site-check.ts', 'scripts/docs/stack.ts', 'scripts/docs/responsive-check.ts'],
    rules: { 'no-console': 'off' },
  },
);
