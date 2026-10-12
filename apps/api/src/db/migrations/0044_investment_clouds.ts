import type { Migration } from './types';

/**
 * Savings clouds inside investment portfolios (additive only: no existing row
 * is changed).
 *
 * - investment_clouds: a named balance of one portfolio, its display mode
 *   (daily / monthly), return mode (simulated estimate or recorded actual
 *   returns), optional goal, monthly target and planned withdrawal date.
 * - investment_cloud_rates: the APY the user sets, with the date it applies
 *   from (one per day; a change applies from its date on and never rewrites
 *   earlier days). Changes are kept in audit_log.
 * - investment_cloud_transactions: deposits, withdrawals and actual returns
 *   the user records (at most one live return per cloud and day). Never
 *   edited: reversed with a reason. A deposit / withdrawal may name a wallet
 *   (linked portfolios, explicit): it reaches the wallet only through
 *   wallet_movements (cloud_funding / cloud_return), so it is counted once.
 */
export const migration: Migration = {
  id: '0044_investment_clouds',
  sql: /* sql */ `
CREATE TABLE investment_clouds (
  id                      INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                 INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id            INTEGER       NOT NULL,
  name                    TEXT          NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  description             TEXT          CHECK (length(description) <= 300),
  icon                    TEXT          NOT NULL DEFAULT 'cloud' CHECK (icon IN ('cloud', 'piggy', 'home', 'car', 'plane', 'graduation', 'heart', 'gift', 'shield', 'star')),
  display_mode            TEXT          NOT NULL DEFAULT 'daily' CHECK (display_mode IN ('daily', 'monthly')),
  return_mode             TEXT          NOT NULL DEFAULT 'simulated' CHECK (return_mode IN ('simulated', 'recorded')),
  goal_amount             NUMERIC(14,2) CHECK (goal_amount > 0),
  monthly_target          NUMERIC(14,2) CHECK (monthly_target > 0),
  planned_withdrawal_date DATE,
  start_date              DATE          NOT NULL,
  status                  TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  request_id              UUID,
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_clouds_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_clouds_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_investment_clouds_name ON investment_clouds (portfolio_id, lower(name)) WHERE status = 'active';
CREATE UNIQUE INDEX uq_investment_clouds_request ON investment_clouds (user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE investment_cloud_rates (
  id             INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  cloud_id       INTEGER      NOT NULL,
  effective_from DATE         NOT NULL,
  apy            NUMERIC(7,4) NOT NULL CHECK (apy >= 0 AND apy <= 100),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_cloud_rates_day UNIQUE (cloud_id, effective_from),
  CONSTRAINT fk_investment_cloud_rates_cloud FOREIGN KEY (user_id, cloud_id) REFERENCES investment_clouds (user_id, id) ON DELETE CASCADE
);

CREATE TABLE investment_cloud_transactions (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  cloud_id        INTEGER       NOT NULL,
  type            TEXT          NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'return')),
  date            DATE          NOT NULL,
  amount          NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id       INTEGER,
  notes           TEXT          CHECK (length(notes) <= 300),
  request_id      UUID,
  reversed_at     TIMESTAMPTZ,
  reversal_reason TEXT          CHECK (length(reversal_reason) <= 300),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_investment_cloud_transactions_cloud FOREIGN KEY (user_id, cloud_id) REFERENCES investment_clouds (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_cloud_transactions_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT chk_investment_cloud_transactions_wallet CHECK (wallet_id IS NULL OR type IN ('deposit', 'withdrawal')),
  CONSTRAINT chk_investment_cloud_transactions_reversal CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL))
);
CREATE INDEX idx_investment_cloud_transactions_cloud ON investment_cloud_transactions (cloud_id, date, id);
CREATE UNIQUE INDEX uq_investment_cloud_transactions_request ON investment_cloud_transactions (user_id, request_id) WHERE request_id IS NOT NULL;
-- One recorded return per cloud and day (no duplicate accrual entries).
CREATE UNIQUE INDEX uq_investment_cloud_transactions_return ON investment_cloud_transactions (cloud_id, date) WHERE type = 'return' AND reversed_at IS NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['investment_clouds', 'investment_cloud_rates', 'investment_cloud_transactions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_clouds, investment_cloud_rates TO pfm_app;
-- Transactions are never edited one by one: only reversed (or removed with their cloud).
GRANT SELECT, INSERT, DELETE ON investment_cloud_transactions TO pfm_app;
GRANT UPDATE (reversed_at, reversal_reason) ON investment_cloud_transactions TO pfm_app;

CREATE TRIGGER trg_investment_clouds_updated_at BEFORE UPDATE ON investment_clouds FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_cloud_rates_updated_at BEFORE UPDATE ON investment_cloud_rates FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_clouds_audit AFTER UPDATE OR DELETE ON investment_clouds FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_investment_cloud_rates_audit AFTER UPDATE OR DELETE ON investment_cloud_rates FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_investment_cloud_transactions_audit AFTER UPDATE OR DELETE ON investment_cloud_transactions FOR EACH ROW EXECUTE FUNCTION audit_row_change();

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
   WHERE t.wallet_id IS NOT NULL AND t.reversed_at IS NULL AND t.type IN ('deposit', 'withdrawal');
`,
};
