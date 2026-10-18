import type { Migration } from './types';

/**
 * Control over each installment of a card plan: pay a chosen installment,
 * mark it unpaid, correct its payment, and fix its number.
 *
 * - credit_card_installment_payments: a card repayment (its wallet transfer)
 *   assigned to ONE installment line. The card's payments are still applied
 *   oldest due first, except that an assigned payment pays its own line
 *   first. One line per payment (unique transfer); several partial payments
 *   may share a line. The link goes with its transfer: reversing a payment
 *   (credit_card_repayment_reversals keeps it) removes the link, and the
 *   plan's 'payment_reversed' event records which installment it paid.
 *   The assignment may be changed (audited).
 * - credit_card_installments.number may be changed by the app (a label: due
 *   dates, amounts and payments stay; numbers stay unique per plan).
 * - Plan events: 'renumbered' and 'payment_assigned'.
 * Additive: no existing row changes; existing payments stay unassigned.
 */
export const migration: Migration = {
  id: '0062_installment_line_control',
  sql: /* sql */ `
ALTER TABLE credit_card_installments ADD CONSTRAINT uq_credit_card_installments_user_id UNIQUE (user_id, id);
GRANT UPDATE (number) ON credit_card_installments TO pfm_app;

CREATE TABLE credit_card_installment_payments (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  line_id     INTEGER     NOT NULL,
  transfer_id INTEGER     NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_credit_card_installment_payments_line FOREIGN KEY (user_id, line_id) REFERENCES credit_card_installments (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_credit_card_installment_payments_transfer FOREIGN KEY (user_id, transfer_id) REFERENCES wallet_transfers (user_id, id) ON DELETE CASCADE,
  -- One payment pays one installment.
  CONSTRAINT uq_credit_card_installment_payments_transfer UNIQUE (transfer_id)
);
CREATE INDEX idx_credit_card_installment_payments_line ON credit_card_installment_payments (line_id);
ALTER TABLE credit_card_installment_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_card_installment_payments USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON credit_card_installment_payments TO pfm_app;
GRANT UPDATE (line_id) ON credit_card_installment_payments TO pfm_app;
CREATE TRIGGER trg_credit_card_installment_payments_audit AFTER UPDATE OR DELETE ON credit_card_installment_payments FOR EACH ROW EXECUTE FUNCTION audit_row_change();

ALTER TABLE credit_card_installment_events DROP CONSTRAINT credit_card_installment_events_kind_check;
ALTER TABLE credit_card_installment_events ADD CONSTRAINT credit_card_installment_events_kind_check
  CHECK (kind IN ('created', 'edited', 'rescheduled', 'settled', 'cancelled', 'paid', 'payment_reversed', 'renumbered', 'payment_assigned'));
`,
};
