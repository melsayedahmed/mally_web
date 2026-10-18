import type { Migration } from './types';

/**
 * An installment may be recorded as paid without touching any wallet of the
 * app ("تسجيل السداد بدون التأثير على المحفظة": paid from money the app does
 * not track).
 *
 * - credit_card_installment_payments.method: 'wallet' (as before: a card
 *   repayment, its wallet transfer) or 'external' (no transfer: its own date,
 *   amount and notes). Existing rows are 'wallet' and keep their meaning.
 * - An external payment still pays the card: it lowers the card's debt (the
 *   card's own ledger) through the 'card_external_payment' movement — the card
 *   wallet only; no money wallet is debited or credited, and no transfer or
 *   income is created to simulate it.
 * - Marking it unpaid keeps the row (history): reversed_at + reversal_reason;
 *   a reversed payment leaves the card ledger and is never changed again.
 * - request_id makes a retried payment return the first one.
 * Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0063_installment_external_payments',
  sql: /* sql */ `
ALTER TABLE credit_card_installment_payments
  ADD COLUMN method          TEXT          NOT NULL DEFAULT 'wallet' CHECK (method IN ('wallet', 'external')),
  ADD COLUMN date            DATE,
  ADD COLUMN amount          NUMERIC(14,2) CHECK (amount > 0),
  ADD COLUMN notes           TEXT          CHECK (char_length(notes) <= 300),
  ADD COLUMN request_id      UUID,
  ADD COLUMN reversed_at     TIMESTAMPTZ,
  ADD COLUMN reversal_reason TEXT          CHECK (char_length(reversal_reason) <= 300),
  ALTER COLUMN transfer_id DROP NOT NULL;

-- A wallet payment is its transfer (date and amount come from it); an external one carries its own.
ALTER TABLE credit_card_installment_payments ADD CONSTRAINT ck_credit_card_installment_payments_shape CHECK (
  (method = 'wallet' AND transfer_id IS NOT NULL AND date IS NULL AND amount IS NULL AND reversed_at IS NULL)
  OR (method = 'external' AND transfer_id IS NULL AND date IS NOT NULL AND amount IS NOT NULL)
);
ALTER TABLE credit_card_installment_payments ADD CONSTRAINT ck_credit_card_installment_payments_reversal CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL));
CREATE UNIQUE INDEX uq_credit_card_installment_payments_request ON credit_card_installment_payments (user_id, request_id) WHERE request_id IS NOT NULL;
GRANT UPDATE (reversed_at, reversal_reason) ON credit_card_installment_payments TO pfm_app;

-- A reversed payment is history: never restored, moved or changed.
CREATE FUNCTION credit_card_installment_payments_keep_reversed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'a reversed installment payment cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_credit_card_installment_payments_keep_reversed BEFORE UPDATE ON credit_card_installment_payments
  FOR EACH ROW EXECUTE FUNCTION credit_card_installment_payments_keep_reversed();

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
