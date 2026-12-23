import type { Migration } from './types';

/**
 * «الشراء كان بعملة تانية»: an expense paid in another currency than its wallet's (a $20 purchase on an EGP card).
 *
 * The wallet still loses `amount`, in its own currency, exactly as before; these columns only keep what was paid
 * and the rate the bank charged it at (amount = original_amount × original_rate, rounded to the piastre — worked
 * out by the server). All three or none; never the wallet's own currency (checked by the API, which knows it).
 *
 * Additive only: every existing expense has none of them, so no figure changes.
 */
export const migration: Migration = {
  id: '0142_expense_foreign_currency',
  sql: /* sql */ `
ALTER TABLE expense_transactions
  ADD COLUMN original_amount   NUMERIC(14,2) CONSTRAINT chk_expense_original_amount CHECK (original_amount > 0),
  ADD COLUMN original_currency CHAR(3)       CONSTRAINT chk_expense_original_currency CHECK (original_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN original_rate     NUMERIC(18,6) CONSTRAINT chk_expense_original_rate CHECK (original_rate > 0),
  ADD CONSTRAINT chk_expense_original_all_or_none CHECK (
    (original_amount IS NULL) = (original_currency IS NULL) AND (original_amount IS NULL) = (original_rate IS NULL)
  );
`,
};
