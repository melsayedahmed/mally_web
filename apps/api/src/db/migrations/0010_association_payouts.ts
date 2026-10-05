import type { Migration } from './types';

/**
 * Association payouts (استلام الجمعية).
 *
 * Collecting the pot is a return of the member's own contributions: every
 * installment was already booked as an expense under «جمعيات», so the payout
 * increases the receiving wallet but is NOT income (and does not reduce
 * expenses). It is a wallet movement of its own kind, 'association_payout'.
 *
 * The ledger view is redefined with that one extra branch; every existing
 * branch is unchanged (current column names after 0007/0008).
 */
export const migration: Migration = {
  id: '0010_association_payouts',
  sql: /* sql */ `
CREATE TABLE association_payouts (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  association_id INTEGER       NOT NULL REFERENCES associations (id) ON DELETE CASCADE,
  date           DATE          NOT NULL,
  amount         NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id      INTEGER       NOT NULL REFERENCES wallets (id),
  notes          TEXT,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_association_payouts_association ON association_payouts (association_id);
CREATE INDEX idx_association_payouts_wallet ON association_payouts (wallet_id, date);

CREATE TRIGGER trg_association_payouts_updated_at BEFORE UPDATE ON association_payouts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_association_payouts_audit AFTER UPDATE OR DELETE ON association_payouts
  FOR EACH ROW EXECUTE FUNCTION audit_row_change();

CREATE OR REPLACE VIEW wallet_movements AS
  SELECT 'income'::text AS kind, id AS source_id, wallet_id, date, amount, description, created_at
    FROM income_transactions
  UNION ALL
  SELECT 'expense', id, wallet_id, date, amount, description, created_at
    FROM expense_transactions
  UNION ALL
  SELECT 'transfer_in', id, to_wallet_id, date, amount, notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'transfer_out', id, from_wallet_id, date, amount, notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'loan_given', id, wallet_id, date, principal, borrower_name, created_at
    FROM loans
  UNION ALL
  SELECT 'loan_repayment_received', r.id, r.wallet_id, r.date, r.amount, l.borrower_name, r.created_at
    FROM loan_repayments r JOIN loans l ON l.id = r.loan_id
  UNION ALL
  SELECT 'debt_received', id, wallet_id, date, principal, lender_name, created_at
    FROM debts
  UNION ALL
  SELECT 'debt_repayment', r.id, r.wallet_id, r.date, r.amount, d.lender_name, r.created_at
    FROM debt_repayments r JOIN debts d ON d.id = r.debt_id
  UNION ALL
  SELECT CASE WHEN type = 'buy' THEN 'gold_purchase' ELSE 'gold_sale' END,
         id, wallet_id, date, purchase_price, description, created_at
    FROM gold_transactions WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_purchase', id, wallet_id, start_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_redemption', id, redemption_wallet_id, redeemed_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE redemption_wallet_id IS NOT NULL AND redeemed_date IS NOT NULL
  UNION ALL
  SELECT 'association_payout', p.id, p.wallet_id, p.date, p.amount, a.name, p.created_at
    FROM association_payouts p JOIN associations a ON a.id = p.association_id;
`,
};
