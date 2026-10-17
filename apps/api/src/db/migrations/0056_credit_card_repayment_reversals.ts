import type { Migration } from './types';

/**
 * Reversing a credit-card payment (التراجع عن السداد).
 *
 * A card payment is a wallet transfer into the card's wallet (no expense);
 * the card applies all its payments oldest due first, so what each
 * installment line has received — and its principal / interest / fees split —
 * is derived, never stored. Reversing a payment therefore removes its
 * transfer from the ledger (with the transfer's fee expense, if any): the
 * source wallet gets back exactly what left it, the card owes the amount
 * again, and every figure (outstanding, available credit, statements' paid
 * amounts, line states) is recomputed from the payments still active. The
 * purchase, its interest and fees expenses and the installment schedule are
 * not touched.
 *
 * credit_card_repayment_reversals keeps the reversed payment as it was
 * (date, amount, source wallet, fee, notes, request id, when it was recorded)
 * with the reason and when it was reversed; the audit trigger on
 * wallet_transfers keeps a full copy of the transfer too. One row per
 * transfer, never edited or deleted on its own (removed only with its card).
 *
 * credit_card_installment_events gains 'payment_reversed': a plan whose lines
 * lose paid amounts to a reversal records what changed.
 *
 * Existing data: no row is changed.
 */
export const migration: Migration = {
  id: '0056_credit_card_repayment_reversals',
  sql: /* sql */ `
CREATE TABLE credit_card_repayment_reversals (
  id               INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  card_id          INTEGER       NOT NULL,
  transfer_id      INTEGER       NOT NULL,
  date             DATE          NOT NULL,
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  fee_amount       NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  fee_payer        TEXT          CHECK (fee_payer IN ('source', 'destination')),
  from_wallet_id   INTEGER       NOT NULL,
  from_wallet_name TEXT          NOT NULL,
  notes            TEXT,
  request_id       UUID,
  recorded_at      TIMESTAMPTZ   NOT NULL,
  reason           TEXT          CHECK (length(reason) <= 300),
  reversed_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_credit_card_repayment_reversals_user_id UNIQUE (user_id, id),
  -- A payment is reversed once.
  CONSTRAINT uq_credit_card_repayment_reversals_transfer UNIQUE (user_id, transfer_id),
  CONSTRAINT fk_credit_card_repayment_reversals_card FOREIGN KEY (user_id, card_id) REFERENCES credit_cards (user_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_credit_card_repayment_reversals_fee CHECK ((fee_amount > 0) = (fee_payer IS NOT NULL))
);
CREATE INDEX idx_credit_card_repayment_reversals_card ON credit_card_repayment_reversals (card_id, date);

ALTER TABLE credit_card_repayment_reversals ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_card_repayment_reversals USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- History: written once, never edited or deleted one by one.
GRANT SELECT, INSERT ON credit_card_repayment_reversals TO pfm_app;

ALTER TABLE credit_card_installment_events DROP CONSTRAINT credit_card_installment_events_kind_check;
ALTER TABLE credit_card_installment_events ADD CONSTRAINT credit_card_installment_events_kind_check
  CHECK (kind IN ('created', 'edited', 'rescheduled', 'settled', 'cancelled', 'paid', 'payment_reversed'));
`,
};
