import type { Migration } from './types';

/**
 * Merging a wallet into an account (P1·S8). An older wallet that was really a way to reach another account's money
 * (a "card" wallet kept beside the bank account) becomes a payment instrument on that account, its history kept.
 *
 * - wallet_consolidations: one row per merge — the old wallet (source), the account (target), the instrument that
 *   takes the old wallet's place, the merge day, how the old wallet's balance was closed (transfer_amount moved to
 *   the account by a transfer; adjustment_amount: the same money recorded twice, removed), the settings moved to the
 *   account (repointed: [{key, table, column, rowId, name, from, to}], so undo returns exactly those still pointing
 *   at the account), the old name when the wallet was renamed, and its status before. request_id makes a repeated
 *   confirmation return the first merge. undone_at marks an undone merge (the row stays as history). One live merge
 *   per old wallet.
 * - wallet_transfers.consolidation_id: the transfer a merge made (changed or removed only by undoing the merge).
 * - wallet_movements: as 0114, plus the adjustment as 'consolidation_adjustment_out' on the old wallet on the merge
 *   day while the merge is live (a new class, 'adjustment': never income, expense or savings).
 * - Row-level security like every user table; same-user composite keys (NO ACTION: deleting an account removes
 *   every side together); the API role may read, add and mark a merge undone; changes are audited.
 *
 * Additive: a new empty table, a new empty column, and a view branch that reads only the new table. No existing
 * row, amount, balance or report changes.
 */
export const migration: Migration = {
  id: '0132_wallet_consolidations',
  sql: /* sql */ `
CREATE TABLE wallet_consolidations (
  id                INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id           INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  source_wallet_id  INTEGER       NOT NULL,
  target_wallet_id  INTEGER       NOT NULL,
  instrument_id     INTEGER       NOT NULL,
  date              DATE          NOT NULL,
  transfer_amount   NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (transfer_amount >= 0),
  adjustment_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (adjustment_amount >= 0),
  repointed         JSONB         NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(repointed) = 'array'),
  renamed_from      TEXT,
  source_status     TEXT          NOT NULL CHECK (source_status IN ('active', 'inactive')),
  request_id        UUID          NOT NULL,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  undone_at         TIMESTAMPTZ,
  CONSTRAINT uq_wallet_consolidations_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_wallet_consolidations_request UNIQUE (user_id, request_id),
  CONSTRAINT chk_wallet_consolidations_sides CHECK (source_wallet_id <> target_wallet_id),
  CONSTRAINT fk_wallet_consolidations_source FOREIGN KEY (user_id, source_wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_wallet_consolidations_target FOREIGN KEY (user_id, target_wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_wallet_consolidations_instrument FOREIGN KEY (user_id, instrument_id) REFERENCES payment_instruments (user_id, id)
);
CREATE UNIQUE INDEX uq_wallet_consolidations_live_source ON wallet_consolidations (user_id, source_wallet_id) WHERE undone_at IS NULL;
CREATE INDEX idx_wallet_consolidations_target ON wallet_consolidations (user_id, target_wallet_id);
ALTER TABLE wallet_consolidations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON wallet_consolidations USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_wallet_consolidations_audit AFTER UPDATE OR DELETE ON wallet_consolidations FOR EACH ROW EXECUTE FUNCTION audit_row_change();
GRANT SELECT, INSERT ON wallet_consolidations TO pfm_app;
GRANT UPDATE (undone_at) ON wallet_consolidations TO pfm_app;

ALTER TABLE wallet_transfers
  ADD COLUMN consolidation_id INTEGER,
  ADD CONSTRAINT fk_wallet_transfers_consolidation FOREIGN KEY (user_id, consolidation_id) REFERENCES wallet_consolidations (user_id, id);
CREATE UNIQUE INDEX uq_wallet_transfers_consolidation ON wallet_transfers (consolidation_id) WHERE consolidation_id IS NOT NULL;

-- As 0114, plus a merge's adjustment on the old wallet (the duplicate money leaving the net worth on the merge day).
CREATE OR REPLACE VIEW wallet_movements WITH (security_invoker = true) AS
  SELECT 'income'::text AS kind, id AS source_id, wallet_id, date, amount, description, created_at
    FROM income_transactions
  UNION ALL
  SELECT 'expense', id, wallet_id, date, amount, description, created_at
    FROM expense_transactions
  UNION ALL
  SELECT 'transfer_in', id, to_wallet_id, date, coalesce(to_amount, amount), notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'transfer_out', id, from_wallet_id, date, amount, notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'loan_given', id, wallet_id, date, principal, borrower_name, created_at
    FROM loans WHERE affects_wallet
  UNION ALL
  SELECT 'loan_repayment_received', r.id, r.wallet_id, r.date, r.amount, l.borrower_name, r.created_at
    FROM loan_repayments r JOIN loans l ON l.id = r.loan_id
  UNION ALL
  SELECT 'debt_received', id, wallet_id, date, principal, lender_name, created_at
    FROM debts WHERE affects_wallet
  UNION ALL
  SELECT 'debt_repayment', r.id, r.wallet_id, coalesce(r.wallet_date, r.date), coalesce(r.wallet_amount, r.amount), d.lender_name, r.created_at
    FROM debt_repayments r JOIN debts d ON d.id = r.debt_id
   WHERE r.wallet_id IS NOT NULL AND coalesce(r.wallet_amount, r.amount) > 0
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
    FROM association_payouts p JOIN associations a ON a.id = p.association_id
   WHERE p.income_transaction_id IS NULL
  UNION ALL
  SELECT CASE WHEN t.type = 'deposit' THEN 'investment_funding' ELSE 'investment_return' END,
         t.id, t.wallet_id, t.trade_date, t.net_amount, p.name, t.created_at
    FROM investment_transactions t JOIN investment_portfolios p ON p.id = t.portfolio_id
   WHERE t.wallet_id IS NOT NULL AND t.reversed_at IS NULL AND t.type IN ('deposit', 'withdrawal')
  UNION ALL
  SELECT CASE WHEN t.type = 'deposit' THEN 'cloud_funding' ELSE 'cloud_return' END,
         t.id, t.wallet_id, t.date, t.amount, c.name, t.created_at
    FROM investment_cloud_transactions t JOIN investment_clouds c ON c.id = t.cloud_id
   WHERE t.wallet_id IS NOT NULL AND t.reversed_at IS NULL AND t.type IN ('deposit', 'withdrawal')
  UNION ALL
  SELECT 'card_external_payment', e.id, c.wallet_id, e.date, e.amount, 'سداد قسط بدون محفظة — ' || p.description, e.created_at
    FROM credit_card_installment_payments e
    JOIN credit_card_installments l ON l.id = e.line_id
    JOIN credit_card_installment_plans p ON p.id = l.plan_id
    JOIN credit_cards c ON c.id = p.card_id
   WHERE e.method = 'external' AND e.reversed_at IS NULL
  UNION ALL
  SELECT 'asset_payment', p.id, p.wallet_id, p.date, p.principal_amount, a.name, p.created_at
    FROM asset_payments p JOIN assets a ON a.id = p.asset_id
   WHERE p.method = 'wallet' AND p.reversed_at IS NULL AND p.principal_amount > 0
  UNION ALL
  SELECT 'consolidation_adjustment_out', c.id, c.source_wallet_id, c.date, c.adjustment_amount, 'تسوية دمج في ' || tw.name, c.created_at
    FROM wallet_consolidations c JOIN wallets tw ON tw.id = c.target_wallet_id
   WHERE c.undone_at IS NULL AND c.adjustment_amount > 0;
`,
};
