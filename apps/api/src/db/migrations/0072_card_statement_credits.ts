import type { Migration } from './types';

/**
 * Card purchase corrections that reach closed statements, permanent purchase
 * deletion, and moving one installment's due date.
 *
 * - credit_card_statement_credits: a closed statement is history — its
 *   printed balance and lines never change. When a purchase, an installment
 *   plan or a down payment that it billed is deleted / cancelled / undone, the
 *   amount it billed is recorded here as a credit against that statement (what
 *   the bank shows as a refund). The statement then owes its balance less its
 *   credits; the row keeps a description of what was reversed. Append-only.
 * - Permanent deletion of an installment purchase: the app role may delete a
 *   plan, its lines, its events and its line-payment links (each deletion is
 *   still written to audit_log by the existing triggers where they exist).
 * - One unbilled installment's billing / due date may be moved.
 * Additive: no existing row changes; every balance stays the same.
 */
export const migration: Migration = {
  id: '0072_card_statement_credits',
  sql: /* sql */ `
CREATE TABLE credit_card_statement_credits (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  statement_id INTEGER       NOT NULL,
  amount       NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  kind         TEXT          NOT NULL CHECK (kind IN ('purchase_deleted', 'plan_cancelled', 'down_payment_undone')),
  description  TEXT          NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 300),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_credit_card_statement_credits_statement FOREIGN KEY (user_id, statement_id) REFERENCES credit_card_statements (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_credit_card_statement_credits_statement ON credit_card_statement_credits (statement_id);
ALTER TABLE credit_card_statement_credits ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_card_statement_credits USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON credit_card_statement_credits TO pfm_app;

GRANT DELETE ON credit_card_installment_plans, credit_card_installments, credit_card_installment_events, credit_card_installment_payments TO pfm_app;
GRANT UPDATE (billing_date, due_date) ON credit_card_installments TO pfm_app;
`,
};
