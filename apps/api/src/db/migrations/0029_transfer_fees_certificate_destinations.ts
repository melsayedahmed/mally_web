import type { Migration } from './types';

/**
 * Wallet transfer fees and certificate payout destinations.
 *
 * Transfer fees
 * - wallets.transfer_fee_*: each wallet's own fee rule for transfers made
 *   from it (disabled by default): method (fixed / percentage / per_unit),
 *   optional fixed fee added to the variable part, per-unit fee and unit with
 *   how units are counted (proportional / ceiling / floor), minimum, maximum,
 *   and who bears it (source or destination). Enabled rules must be complete.
 * - wallet_transfers.fee_amount / fee_payer / fee_rule: the fee actually
 *   charged and the rule it came from, kept as recorded. request_id makes a
 *   retried create return the same transfer (unique per user).
 * - expense_transactions.transfer_id: the fee is an expense of the paying
 *   wallet linked to its transfer (one per transfer, deleted with it).
 *
 * Certificate destinations
 * - bank_certificates.return_wallet_id ("محفظة استلام العائد") and
 *   maturity_wallet_id: default wallets for interest and for the principal.
 * - certificate_returns.destination_wallet_id: the planned wallet of each
 *   return not yet received, so a destination change can apply from a date.
 * - bank_certificates.maturity_income_transaction_id: income recorded at
 *   redemption for other maturity proceeds.
 *
 * Every reference is a same-user composite foreign key. Existing data:
 * every wallet has fees disabled, every transfer a zero fee, and every
 * certificate and return no destination (chosen at receipt, as before).
 * No amount, date, balance or transaction is changed.
 */
export const migration: Migration = {
  id: '0029_transfer_fees_certificate_destinations',
  sql: /* sql */ `
ALTER TABLE wallets
  ADD COLUMN transfer_fee_enabled       BOOLEAN       NOT NULL DEFAULT false,
  ADD COLUMN transfer_fee_method        TEXT          CHECK (transfer_fee_method IN ('fixed', 'percentage', 'per_unit')),
  ADD COLUMN transfer_fee_fixed         NUMERIC(14,2) CHECK (transfer_fee_fixed >= 0),
  ADD COLUMN transfer_fee_percent       NUMERIC(7,4)  CHECK (transfer_fee_percent > 0 AND transfer_fee_percent <= 100),
  ADD COLUMN transfer_fee_per_unit      NUMERIC(14,2) CHECK (transfer_fee_per_unit >= 0),
  ADD COLUMN transfer_fee_unit_amount   NUMERIC(14,2) CHECK (transfer_fee_unit_amount > 0),
  ADD COLUMN transfer_fee_unit_rounding TEXT          NOT NULL DEFAULT 'proportional' CHECK (transfer_fee_unit_rounding IN ('proportional', 'ceiling', 'floor')),
  ADD COLUMN transfer_fee_min           NUMERIC(14,2) CHECK (transfer_fee_min >= 0),
  ADD COLUMN transfer_fee_max           NUMERIC(14,2) CHECK (transfer_fee_max >= 0),
  ADD COLUMN transfer_fee_payer         TEXT          NOT NULL DEFAULT 'source' CHECK (transfer_fee_payer IN ('source', 'destination')),
  ADD CONSTRAINT chk_wallets_transfer_fee CHECK (
    NOT transfer_fee_enabled OR (
      transfer_fee_method IS NOT NULL
      AND (transfer_fee_method <> 'fixed' OR transfer_fee_fixed > 0)
      AND (transfer_fee_method <> 'percentage' OR transfer_fee_percent IS NOT NULL)
      AND (transfer_fee_method <> 'per_unit' OR (transfer_fee_per_unit > 0 AND transfer_fee_unit_amount IS NOT NULL))
      AND (transfer_fee_min IS NULL OR transfer_fee_max IS NULL OR transfer_fee_min <= transfer_fee_max)
    )
  );

ALTER TABLE wallet_transfers
  ADD COLUMN fee_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  ADD COLUMN fee_payer  TEXT CHECK (fee_payer IN ('source', 'destination')),
  ADD COLUMN fee_rule   JSONB,
  ADD COLUMN request_id UUID,
  ADD CONSTRAINT chk_wallet_transfers_fee CHECK ((fee_amount > 0) = (fee_payer IS NOT NULL)),
  ADD CONSTRAINT chk_wallet_transfers_fee_below_amount CHECK (fee_payer IS DISTINCT FROM 'destination' OR fee_amount < amount),
  ADD CONSTRAINT uq_wallet_transfers_user_id UNIQUE (user_id, id);
CREATE UNIQUE INDEX uq_wallet_transfers_request ON wallet_transfers (user_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE expense_transactions
  ADD COLUMN transfer_id INTEGER,
  ADD CONSTRAINT fk_expense_transactions_transfer FOREIGN KEY (user_id, transfer_id) REFERENCES wallet_transfers (user_id, id) ON DELETE CASCADE;
CREATE UNIQUE INDEX uq_expense_transactions_transfer ON expense_transactions (transfer_id) WHERE transfer_id IS NOT NULL;

ALTER TABLE bank_certificates
  ADD COLUMN return_wallet_id INTEGER,
  ADD COLUMN maturity_wallet_id INTEGER,
  ADD COLUMN maturity_income_transaction_id INTEGER,
  ADD CONSTRAINT fk_bank_certificates_return_wallet FOREIGN KEY (user_id, return_wallet_id) REFERENCES wallets (user_id, id),
  ADD CONSTRAINT fk_bank_certificates_maturity_wallet FOREIGN KEY (user_id, maturity_wallet_id) REFERENCES wallets (user_id, id),
  ADD CONSTRAINT fk_bank_certificates_maturity_income FOREIGN KEY (user_id, maturity_income_transaction_id) REFERENCES income_transactions (user_id, id),
  ADD CONSTRAINT chk_bank_certificates_maturity_income CHECK (maturity_income_transaction_id IS NULL OR redeemed_date IS NOT NULL);
CREATE UNIQUE INDEX uq_bank_certificates_maturity_income ON bank_certificates (maturity_income_transaction_id) WHERE maturity_income_transaction_id IS NOT NULL;

ALTER TABLE certificate_returns
  ADD COLUMN destination_wallet_id INTEGER,
  ADD CONSTRAINT fk_certificate_returns_destination FOREIGN KEY (user_id, destination_wallet_id) REFERENCES wallets (user_id, id);
`,
};
