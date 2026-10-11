import type { Migration } from './types';

/**
 * Fees on expenses ("تطبيق رسوم العملية"): an expense paid from a wallet that
 * has a fee rule (wallets.transfer_fee_*) may carry that wallet's fee.
 *
 * - expense_transactions.apply_fee / fee_amount / fee_rule: on the expense
 *   itself — whether the user applied the fee, the fee charged and the rule
 *   it came from, kept as recorded (later wallet changes don't touch them).
 * - expense_transactions.fee_for_expense_id: the fee is its own expense row
 *   (category "رسوم التحويل", same wallet and date) linked to the expense it
 *   belongs to — one per expense, deleted with it. The expense keeps its own
 *   amount and category; only the fee is added, so nothing is counted twice.
 * - expense_transactions.request_id: a retried create returns the same
 *   expense (unique per user), so a fee is never charged twice.
 *
 * Existing data: every expense keeps apply_fee = false and a zero fee; no
 * amount, balance or report changes.
 */
export const migration: Migration = {
  id: '0036_expense_fees',
  sql: /* sql */ `
ALTER TABLE expense_transactions
  ADD COLUMN apply_fee          BOOLEAN       NOT NULL DEFAULT false,
  ADD COLUMN fee_amount         NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  ADD COLUMN fee_rule           JSONB,
  ADD COLUMN fee_for_expense_id INTEGER,
  ADD COLUMN request_id         UUID,
  ADD CONSTRAINT fk_expense_transactions_fee_for FOREIGN KEY (user_id, fee_for_expense_id) REFERENCES expense_transactions (user_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT chk_expense_transactions_fee CHECK ((fee_amount > 0) = (fee_rule IS NOT NULL) AND (apply_fee OR fee_amount = 0)),
  ADD CONSTRAINT chk_expense_transactions_fee_row CHECK (
    fee_for_expense_id IS NULL OR (fee_amount = 0 AND NOT apply_fee AND transfer_id IS NULL AND fee_for_expense_id <> id)
  );
CREATE UNIQUE INDEX uq_expense_transactions_fee_for ON expense_transactions (fee_for_expense_id) WHERE fee_for_expense_id IS NOT NULL;
CREATE UNIQUE INDEX uq_expense_transactions_request ON expense_transactions (user_id, request_id) WHERE request_id IS NOT NULL;
`,
};
