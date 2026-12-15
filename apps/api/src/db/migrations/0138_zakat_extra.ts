import type { Migration } from './types';

/**
 * Zakat: everything else in the account can be chosen into the calculation (wallets, stocks and funds, investment
 * clouds, silver, money lent, card credit, assets by category) and debts can be chosen to be deducted.
 *
 * Additive only: one column on zakat_settings holding the choice, empty by default — every account's calculation
 * stays exactly as it was until its owner ticks something. Saved calculations (snapshots) are untouched.
 */
export const migration: Migration = {
  id: '0138_zakat_extra',
  sql: /* sql */ `
ALTER TABLE zakat_settings
  ADD COLUMN extra JSONB NOT NULL DEFAULT '{"parts": [], "excludedWallets": [], "assetCategories": []}'::jsonb
  CHECK (jsonb_typeof(extra) = 'object');
`,
};
