import type { Migration } from './types';

/**
 * Association collections are income.
 *
 * - association_payouts.income_transaction_id: a collection recorded from now
 *   on is booked as an income record of the amount actually received (under
 *   the system source "استلام جمعيات"), created and deleted with it in one
 *   transaction. That income record is what moves the wallet, so such a
 *   collection is no longer an 'association_payout' movement too (the view
 *   below) — the wallet gains the amount once.
 * - Collections recorded before this migration keep no income and stay
 *   'association_payout' movements, exactly as they were: no balance, report
 *   or record changes.
 * - association_payouts.request_id: the client's idempotency key — a retried
 *   collection returns the one already recorded instead of a second one.
 * - A turn may now be collected in several parts: the one-payout-per-turn
 *   index (0026) becomes a plain index. The service keeps every turn's total
 *   within its amount (the association row is locked while it checks).
 */
export const migration: Migration = {
  id: '0093_association_collection_income',
  sql: /* sql */ `
ALTER TABLE association_payouts
  ADD COLUMN income_transaction_id INTEGER,
  ADD COLUMN request_id UUID,
  ADD CONSTRAINT fk_association_payouts_income FOREIGN KEY (user_id, income_transaction_id) REFERENCES income_transactions (user_id, id);
CREATE UNIQUE INDEX uq_association_payouts_income ON association_payouts (income_transaction_id) WHERE income_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_association_payouts_request ON association_payouts (user_id, request_id) WHERE request_id IS NOT NULL;
DROP INDEX uq_association_payouts_turn;
CREATE INDEX idx_association_payouts_turn ON association_payouts (turn_id) WHERE turn_id IS NOT NULL;

-- As 0090, a collection booked as income moves the wallet through that income only.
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
   WHERE e.method = 'external' AND e.reversed_at IS NULL;
`,
};
