import type { Migration } from './types';

/**
 * Gold, from the owner's workbook:
 * - The market gold price per gram at the time of a purchase is not always
 *   known (the workbook records weight, purchase price and sale value only).
 *   It becomes optional; without it the commission is shown as unknown
 *   instead of being guessed. The positive-value check still applies.
 * - Today's market prices also carry the cashback per gram used by the
 *   calculator (sale = (sell price + cashback) × weight).
 */
export const migration: Migration = {
  id: '0011_gold_optional_price_cashback',
  sql: /* sql */ `
ALTER TABLE gold_transactions ALTER COLUMN gold_price_per_gram DROP NOT NULL;
ALTER TABLE gold_pricing ADD COLUMN cashback_per_gram NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (cashback_per_gram >= 0);
`,
};
