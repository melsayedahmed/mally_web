import type { Migration } from './types';

/**
 * Associations (جمعيات) as tracked by the user:
 * - members_count → installments_count (one installment per month)
 * - my_turn_number becomes optional (when the user collects the pot)
 * - prior_paid_count: installments already paid before tracking started.
 *   current installment number = prior_paid_count + payments recorded in the app
 *   (each recorded payment is also an expense under "جمعيات").
 * End date is always derived: EDATE(start_date, installments_count − 1).
 */
export const migration: Migration = {
  id: '0004_associations',
  sql: /* sql */ `
ALTER TABLE associations RENAME COLUMN members_count TO installments_count;
ALTER TABLE associations ALTER COLUMN my_turn_number DROP NOT NULL;
ALTER TABLE associations
  ADD COLUMN prior_paid_count SMALLINT NOT NULL DEFAULT 0 CHECK (prior_paid_count >= 0),
  ADD CONSTRAINT chk_associations_prior_paid CHECK (prior_paid_count <= installments_count);

-- Installment numbers are sequential after the installments paid before tracking.
ALTER TABLE association_payments
  ADD CONSTRAINT chk_association_payments_number CHECK (installment_number >= 1);
`,
};
