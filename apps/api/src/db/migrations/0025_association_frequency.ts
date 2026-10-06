import type { Migration } from './types';

/**
 * Association frequency and shares (no existing data is changed).
 *
 * - frequency: monthly | biweekly | weekly — one installment per period.
 *   Existing associations are monthly (the column default), exactly as before.
 * - shares: the member's «عدد الأفراد» (0.5, 1, 1.5, 2 …); existing rows = 1.
 * - share_amount: the contribution per share per period. NULL on existing
 *   rows, read as installment_amount ÷ shares (= installment_amount for one
 *   share). When set, installment_amount = shares × share_amount exactly.
 *
 * installments_count keeps its meaning: the number of periods. Payments,
 * payouts, expenses and every stored date are untouched.
 */
export const migration: Migration = {
  id: '0025_association_frequency',
  sql: /* sql */ `
ALTER TABLE associations
  ADD COLUMN frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'biweekly', 'weekly')),
  ADD COLUMN shares NUMERIC(5,2) NOT NULL DEFAULT 1 CHECK (shares > 0 AND shares <= 100),
  ADD COLUMN share_amount NUMERIC(14,2) CHECK (share_amount > 0),
  ADD CONSTRAINT chk_associations_installment_shares CHECK (share_amount IS NULL OR installment_amount = share_amount * shares);
`,
};
