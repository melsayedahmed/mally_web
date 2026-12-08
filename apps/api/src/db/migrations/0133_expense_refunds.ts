import type { Migration } from './types';

/**
 * Refunds of an expense (P1·S10): money given back for something bought (a returned item, a cancelled order). Until
 * now a refund could only be recorded as income, which made income look larger than it is.
 *
 * - expense_refunds: one row per refund — the expense it gives back (required), the wallet the money came into
 *   (same user), the day it came, the amount (> 0), the payment instrument it came through (optional), notes, and
 *   request_id so a retried request records it once. The API keeps the rules: all refunds of an expense never exceed
 *   it, a refund is never dated before the expense, the wallet is in the expense's currency and is not a credit card,
 *   only ordinary spending is refunded (not a card purchase, fee, installment or association payment), an expense
 *   with refunds is not deleted and its amount never goes below what was refunded.
 * - wallet_movements: as 0132, plus 'expense_refund' (+1 on the wallet, on the day the money came).
 * - expense_spending: spending as the reports count it — every expense (+) and every refund (−, in its expense's
 *   category, on the day the money came back). Reports, budgets and summaries read it; lists keep reading the
 *   expense records themselves. Income never includes a refund.
 * - Row-level security like every user table; same-user composite keys (NO ACTION); audited; updated_at kept.
 *
 * Additive: a new empty table, a view branch and a new view that read only it and the expenses. No existing row,
 * amount, balance or report changes.
 */
export const migration: Migration = {
  id: '0133_expense_refunds',
  sql: /* sql */ `
CREATE TABLE expense_refunds (
  id            INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  expense_id    INTEGER       NOT NULL,
  wallet_id     INTEGER       NOT NULL,
  date          DATE          NOT NULL,
  amount        NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  instrument_id INTEGER,
  notes         TEXT          CHECK (length(notes) <= 1000),
  request_id    UUID,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_expense_refunds_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_expense_refunds_expense FOREIGN KEY (user_id, expense_id) REFERENCES expense_transactions (user_id, id),
  CONSTRAINT fk_expense_refunds_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_expense_refunds_instrument FOREIGN KEY (user_id, instrument_id) REFERENCES payment_instruments (user_id, id)
);
CREATE UNIQUE INDEX uq_expense_refunds_request ON expense_refunds (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX idx_expense_refunds_expense ON expense_refunds (expense_id);
CREATE INDEX idx_expense_refunds_wallet_date ON expense_refunds (wallet_id, date);
ALTER TABLE expense_refunds ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_refunds USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_expense_refunds_audit AFTER UPDATE OR DELETE ON expense_refunds FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_expense_refunds_updated_at BEFORE UPDATE ON expense_refunds FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON expense_refunds TO pfm_app;

-- As 0132, plus a refund coming into its wallet on the day the money came.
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
   WHERE c.undone_at IS NULL AND c.adjustment_amount > 0
  UNION ALL
  SELECT 'expense_refund', r.id, r.wallet_id, r.date, r.amount, 'استرداد: ' || c.name, r.created_at
    FROM expense_refunds r JOIN expense_transactions e ON e.id = r.expense_id JOIN expense_categories c ON c.id = e.category_id;

-- Spending as reports count it: expenses, less refunds in the month the money came back (in the expense's category).
CREATE VIEW expense_spending WITH (security_invoker = true) AS
  SELECT e.id, e.user_id, e.date, e.amount, e.wallet_id, e.category_id, e.created_at, false AS is_refund
    FROM expense_transactions e
  UNION ALL
  SELECT r.id, r.user_id, r.date, -r.amount, r.wallet_id, e.category_id, r.created_at, true
    FROM expense_refunds r JOIN expense_transactions e ON e.id = r.expense_id;
GRANT SELECT ON expense_spending TO pfm_app;
`,
};
