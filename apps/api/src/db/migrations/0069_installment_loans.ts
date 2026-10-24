import type { Migration } from './types';

/**
 * Installment loans (قرض بالتقسيط) inside the existing debts (الديون) — no
 * second debts module.
 *
 * - debts.debt_type: 'simple' (دين عادي — the default: every existing debt,
 *   unchanged) or 'installment'. debts.loan_terms: the contract's terms as
 *   entered (frequency, interest method and rate, fees, balloon, contract
 *   total…), installment loans only. debts.repayment_wallet_id: the wallet
 *   installments are usually paid from (a default for the payment form).
 * - debt_installments: the loan's schedule (its own principal, interest and
 *   fees per installment). The lines' principal always adds up to the debt's
 *   principal; what is paid of each comes from the allocations.
 * - debt_repayments (each actual payment, as before) gains interest_paid /
 *   fees_paid and cost_expense_id: `amount` stays the principal it repays (so
 *   the liability, its wallet movement and every existing total keep their
 *   meaning — existing rows are all principal); a payment's interest and fees
 *   are one linked expense (system category «فوائد ورسوم التقسيط», as card
 *   installment plans) on the same wallet and date. request_id makes a retried
 *   payment return the first one.
 * - debt_repayment_allocations: which installment each payment paid, part by part.
 * - wallet_movements: a payment that repays no principal (interest / fees
 *   only) has no principal movement — its expense is the movement.
 * Additive: no existing row changes; existing debts stay simple, interest-free.
 */
export const migration: Migration = {
  id: '0069_installment_loans',
  sql: /* sql */ `
ALTER TABLE debts
  ADD COLUMN debt_type           TEXT    NOT NULL DEFAULT 'simple' CHECK (debt_type IN ('simple', 'installment')),
  ADD COLUMN loan_terms          JSONB   CHECK (loan_terms IS NULL OR jsonb_typeof(loan_terms) = 'object'),
  ADD COLUMN repayment_wallet_id INTEGER,
  ADD CONSTRAINT chk_debts_loan_terms CHECK ((debt_type = 'installment') = (loan_terms IS NOT NULL)),
  ADD CONSTRAINT fk_debts_repayment_wallet FOREIGN KEY (user_id, repayment_wallet_id) REFERENCES wallets (user_id, id);

CREATE TABLE debt_installments (
  id         INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  debt_id    INTEGER       NOT NULL,
  number     SMALLINT      NOT NULL CHECK (number >= 1),
  due_date   DATE          NOT NULL,
  principal  NUMERIC(14,2) NOT NULL CHECK (principal >= 0),
  interest   NUMERIC(14,2) NOT NULL CHECK (interest >= 0),
  fees       NUMERIC(14,2) NOT NULL CHECK (fees >= 0),
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_debt_installments_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_debt_installments_number UNIQUE (debt_id, number),
  CONSTRAINT fk_debt_installments_debt FOREIGN KEY (user_id, debt_id) REFERENCES debts (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_debt_installments_due ON debt_installments (due_date);

ALTER TABLE debt_repayments DROP CONSTRAINT debt_repayments_amount_check;
ALTER TABLE debt_repayments
  ADD COLUMN interest_paid   NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (interest_paid >= 0),
  ADD COLUMN fees_paid       NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fees_paid >= 0),
  ADD COLUMN cost_expense_id INTEGER,
  ADD COLUMN request_id      UUID,
  ADD CONSTRAINT chk_debt_repayments_amount CHECK (amount >= 0 AND amount + interest_paid + fees_paid > 0),
  ADD CONSTRAINT chk_debt_repayments_cost CHECK ((interest_paid + fees_paid > 0) = (cost_expense_id IS NOT NULL)),
  ADD CONSTRAINT fk_debt_repayments_cost_expense FOREIGN KEY (user_id, cost_expense_id) REFERENCES expense_transactions (user_id, id);
CREATE UNIQUE INDEX uq_debt_repayments_cost_expense ON debt_repayments (cost_expense_id) WHERE cost_expense_id IS NOT NULL;
CREATE UNIQUE INDEX uq_debt_repayments_request ON debt_repayments (user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE debt_repayment_allocations (
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  repayment_id   INTEGER       NOT NULL,
  installment_id INTEGER       NOT NULL,
  principal      NUMERIC(14,2) NOT NULL CHECK (principal >= 0),
  interest       NUMERIC(14,2) NOT NULL CHECK (interest >= 0),
  fees           NUMERIC(14,2) NOT NULL CHECK (fees >= 0),
  PRIMARY KEY (repayment_id, installment_id),
  CONSTRAINT chk_debt_repayment_allocations_amount CHECK (principal + interest + fees > 0),
  CONSTRAINT fk_debt_repayment_allocations_repayment FOREIGN KEY (user_id, repayment_id) REFERENCES debt_repayments (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_debt_repayment_allocations_installment FOREIGN KEY (user_id, installment_id) REFERENCES debt_installments (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_debt_repayment_allocations_installment ON debt_repayment_allocations (installment_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['debt_installments', 'debt_repayment_allocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON debt_installments TO pfm_app;
GRANT SELECT, INSERT, DELETE ON debt_repayment_allocations TO pfm_app;

CREATE TRIGGER trg_debt_installments_updated_at BEFORE UPDATE ON debt_installments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_debt_installments_audit AFTER UPDATE OR DELETE ON debt_installments FOR EACH ROW EXECUTE FUNCTION audit_row_change();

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
   WHERE r.amount > 0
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
