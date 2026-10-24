import type { Migration } from './types';

/**
 * Debt payments with or without a wallet, and corrections that leave the
 * wallet alone.
 *
 * - debt_repayments.wallet_id may be empty: a payment recorded without wallet
 *   impact (e.g. installments paid before the loan was entered in the app) —
 *   no wallet movement, no interest / fees expense; it still pays the debt.
 * - debt_repayments.wallet_amount / wallet_date: set only when a payment was
 *   corrected with "update the installment only": the wallet movement keeps
 *   the amount and date it had, while the payment's own figures change.
 *   Empty (every existing row) = the movement follows the payment, as before.
 * - A payment's interest / fees expense exists only for a payment with a
 *   wallet (and, after such a correction, keeps its own amount).
 * - wallet_movements: the principal movement of a debt payment is its frozen
 *   amount / date when set, else its own; payments without a wallet have none.
 * Additive: no existing row changes; every wallet balance stays the same.
 */
export const migration: Migration = {
  id: '0070_debt_payment_wallet_impact',
  sql: /* sql */ `
ALTER TABLE debt_repayments ALTER COLUMN wallet_id DROP NOT NULL;
ALTER TABLE debt_repayments
  ADD COLUMN wallet_amount NUMERIC(14,2) CHECK (wallet_amount >= 0),
  ADD COLUMN wallet_date   DATE,
  ADD CONSTRAINT chk_debt_repayments_wallet_frozen CHECK (wallet_id IS NOT NULL OR (wallet_amount IS NULL AND wallet_date IS NULL)),
  ADD CONSTRAINT chk_debt_repayments_wallet_frozen_pair CHECK ((wallet_amount IS NULL) = (wallet_date IS NULL));
ALTER TABLE debt_repayments DROP CONSTRAINT chk_debt_repayments_cost;
ALTER TABLE debt_repayments ADD CONSTRAINT chk_debt_repayments_cost CHECK (cost_expense_id IS NULL OR wallet_id IS NOT NULL);

CREATE OR REPLACE VIEW wallet_movements WITH (security_invoker = true) AS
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
