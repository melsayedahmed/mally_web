import type { Migration } from './types';

/**
 * Initial relational schema.
 *
 * Conventions
 * - Money: NUMERIC(14,2) — exact decimal, never float.
 * - Gold weight: NUMERIC(12,3) grams. Rates: NUMERIC(7,4) percent.
 * - Calendar dates: DATE. Audit timestamps: TIMESTAMPTZ.
 * - Every financial row has id, created_at, updated_at (maintained by trigger).
 * - Foreign keys default to RESTRICT so history can never be orphaned.
 * - UPDATE/DELETE on financial tables is captured in audit_log by trigger, so
 *   historical data is never modified silently.
 */
export const migration: Migration = {
  id: '0001_initial_schema',
  sql: /* sql */ `
-- ------------------------------------------------------------------ helpers

CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE TABLE audit_log (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name  TEXT        NOT NULL,
  row_id      INTEGER     NOT NULL,
  action      TEXT        NOT NULL CHECK (action IN ('UPDATE', 'DELETE')),
  old_data    JSONB       NOT NULL,
  new_data    JSONB,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_log_table_row ON audit_log (table_name, row_id);

CREATE FUNCTION audit_row_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO audit_log (table_name, row_id, action, old_data)
    VALUES (TG_TABLE_NAME, OLD.id, 'DELETE', to_jsonb(OLD));
    RETURN OLD;
  END IF;
  IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    INSERT INTO audit_log (table_name, row_id, action, old_data, new_data)
    VALUES (TG_TABLE_NAME, NEW.id, 'UPDATE', to_jsonb(OLD), to_jsonb(NEW));
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

-- ------------------------------------------------------------------ 1. settings

CREATE TABLE settings (
  id               SMALLINT    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  currency_code    CHAR(3)     NOT NULL DEFAULT 'EGP' CHECK (currency_code = 'EGP'),
  locale           TEXT        NOT NULL DEFAULT 'ar-EG',
  timezone         TEXT        NOT NULL DEFAULT 'Africa/Cairo',
  numbering_system TEXT        NOT NULL DEFAULT 'latn' CHECK (numbering_system IN ('latn', 'arab')),
  payday_day       SMALLINT    CHECK (payday_day BETWEEN 1 AND 31),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------------ 2. expense_categories

CREATE TABLE expense_categories (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
  kind        TEXT        NOT NULL DEFAULT 'essential'
                          CHECK (kind IN ('essential', 'lifestyle', 'obligation', 'other')),
  color       CHAR(7)     NOT NULL DEFAULT '#64748b',
  icon        TEXT,
  is_system   BOOLEAN     NOT NULL DEFAULT false,
  is_archived BOOLEAN     NOT NULL DEFAULT false,
  sort_order  INTEGER     NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_expense_categories_name ON expense_categories (lower(name));

-- ------------------------------------------------------------------ 3. wallets

CREATE TABLE wallets (
  id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name            TEXT          NOT NULL CHECK (length(btrim(name)) > 0),
  type            TEXT          NOT NULL CHECK (type IN ('cash', 'bank', 'e_wallet', 'card', 'other')),
  opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  opening_date    DATE          NOT NULL,
  color           CHAR(7)       NOT NULL DEFAULT '#0f766e',
  is_archived     BOOLEAN       NOT NULL DEFAULT false,
  notes           TEXT,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_wallets_name ON wallets (lower(name));

-- ------------------------------------------------------------------ 4. income_sources

CREATE TABLE income_sources (
  id                      INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name                    TEXT          NOT NULL CHECK (length(btrim(name)) > 0),
  type                    TEXT          NOT NULL
                          CHECK (type IN ('salary', 'freelance', 'business', 'investment', 'rental', 'other')),
  expected_monthly_amount NUMERIC(14,2) CHECK (expected_monthly_amount >= 0),
  is_system               BOOLEAN       NOT NULL DEFAULT false,
  is_active               BOOLEAN       NOT NULL DEFAULT true,
  notes                   TEXT,
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_income_sources_name ON income_sources (lower(name));
CREATE INDEX idx_income_sources_active ON income_sources (is_active);

-- ------------------------------------------------------------------ 5. income_transactions

CREATE TABLE income_transactions (
  id               INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date             DATE          NOT NULL,
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id        INTEGER       NOT NULL REFERENCES wallets (id),
  income_source_id INTEGER       NOT NULL REFERENCES income_sources (id),
  description      TEXT,
  notes            TEXT,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_income_transactions_date ON income_transactions (date);
CREATE INDEX idx_income_transactions_wallet ON income_transactions (wallet_id, date);
CREATE INDEX idx_income_transactions_source ON income_transactions (income_source_id, date);

-- ------------------------------------------------------------------ 6. expense_transactions

CREATE TABLE expense_transactions (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date        DATE          NOT NULL,
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id   INTEGER       NOT NULL REFERENCES wallets (id),
  category_id INTEGER       NOT NULL REFERENCES expense_categories (id),
  description TEXT,
  notes       TEXT,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_expense_transactions_date ON expense_transactions (date);
CREATE INDEX idx_expense_transactions_wallet ON expense_transactions (wallet_id, date);
CREATE INDEX idx_expense_transactions_category ON expense_transactions (category_id, date);

-- ------------------------------------------------------------------ 7. wallet_transfers

CREATE TABLE wallet_transfers (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date           DATE          NOT NULL,
  amount         NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  from_wallet_id INTEGER       NOT NULL REFERENCES wallets (id),
  to_wallet_id   INTEGER       NOT NULL REFERENCES wallets (id),
  notes          TEXT,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_wallet_transfers_distinct CHECK (from_wallet_id <> to_wallet_id)
);
CREATE INDEX idx_wallet_transfers_date ON wallet_transfers (date);
CREATE INDEX idx_wallet_transfers_from ON wallet_transfers (from_wallet_id, date);
CREATE INDEX idx_wallet_transfers_to ON wallet_transfers (to_wallet_id, date);

-- ------------------------------------------------------------------ 8. loans (given) + repayments

CREATE TABLE loans (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date          DATE          NOT NULL,
  borrower_name TEXT          NOT NULL CHECK (length(btrim(borrower_name)) > 0),
  wallet_id     INTEGER       NOT NULL REFERENCES wallets (id),
  principal     NUMERIC(14,2) NOT NULL CHECK (principal > 0),
  due_date      DATE          CHECK (due_date IS NULL OR due_date >= date),
  status        TEXT          NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'partially_settled', 'settled')),
  notes         TEXT,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_loans_date ON loans (date);
CREATE INDEX idx_loans_wallet ON loans (wallet_id);
CREATE INDEX idx_loans_status ON loans (status);

CREATE TABLE loan_repayments (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_id    INTEGER       NOT NULL REFERENCES loans (id),
  date       DATE          NOT NULL,
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id  INTEGER       NOT NULL REFERENCES wallets (id),
  notes      TEXT,
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_loan_repayments_loan ON loan_repayments (loan_id);
CREATE INDEX idx_loan_repayments_date ON loan_repayments (date);
CREATE INDEX idx_loan_repayments_wallet ON loan_repayments (wallet_id);

-- ------------------------------------------------------------------ 9. debts (received) + repayments

CREATE TABLE debts (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date        DATE          NOT NULL,
  lender_name TEXT          NOT NULL CHECK (length(btrim(lender_name)) > 0),
  wallet_id   INTEGER       NOT NULL REFERENCES wallets (id),
  principal   NUMERIC(14,2) NOT NULL CHECK (principal > 0),
  due_date    DATE          CHECK (due_date IS NULL OR due_date >= date),
  status      TEXT          NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'partially_settled', 'settled')),
  notes       TEXT,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_debts_date ON debts (date);
CREATE INDEX idx_debts_wallet ON debts (wallet_id);
CREATE INDEX idx_debts_status ON debts (status);

CREATE TABLE debt_repayments (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  debt_id    INTEGER       NOT NULL REFERENCES debts (id),
  date       DATE          NOT NULL,
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id  INTEGER       NOT NULL REFERENCES wallets (id),
  notes      TEXT,
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_debt_repayments_debt ON debt_repayments (debt_id);
CREATE INDEX idx_debt_repayments_date ON debt_repayments (date);
CREATE INDEX idx_debt_repayments_wallet ON debt_repayments (wallet_id);

-- ------------------------------------------------------------------ 10. associations + payments

CREATE TABLE associations (
  id                 INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name               TEXT          NOT NULL CHECK (length(btrim(name)) > 0),
  organizer_name     TEXT,
  members_count      SMALLINT      NOT NULL CHECK (members_count BETWEEN 2 AND 120),
  installment_amount NUMERIC(14,2) NOT NULL CHECK (installment_amount > 0),
  start_date         DATE          NOT NULL,
  my_turn_number     SMALLINT      NOT NULL,
  default_wallet_id  INTEGER       REFERENCES wallets (id),
  status             TEXT          NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'completed', 'cancelled')),
  notes              TEXT,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_associations_turn CHECK (my_turn_number BETWEEN 1 AND members_count)
);
CREATE INDEX idx_associations_status ON associations (status);
CREATE INDEX idx_associations_start_date ON associations (start_date);

CREATE TABLE association_payments (
  id                     INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  association_id         INTEGER       NOT NULL REFERENCES associations (id),
  installment_number     SMALLINT      NOT NULL CHECK (installment_number >= 1),
  date                   DATE          NOT NULL,
  amount                 NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  wallet_id              INTEGER       NOT NULL REFERENCES wallets (id),
  expense_transaction_id INTEGER       NOT NULL UNIQUE REFERENCES expense_transactions (id),
  notes                  TEXT,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_association_payments_installment UNIQUE (association_id, installment_number)
);
CREATE INDEX idx_association_payments_association ON association_payments (association_id);
CREATE INDEX idx_association_payments_date ON association_payments (date);

-- ------------------------------------------------------------------ 11. budgets

CREATE TABLE budgets (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year        SMALLINT      NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month       SMALLINT      NOT NULL CHECK (month BETWEEN 1 AND 12),
  category_id INTEGER       NOT NULL REFERENCES expense_categories (id),
  amount      NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  notes       TEXT,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_budgets_period_category UNIQUE (year, month, category_id)
);
CREATE INDEX idx_budgets_category ON budgets (category_id);

-- ------------------------------------------------------------------ 12. income_plans

CREATE TABLE income_plans (
  id               INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year             SMALLINT      NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month            SMALLINT      NOT NULL CHECK (month BETWEEN 1 AND 12),
  income_source_id INTEGER       NOT NULL REFERENCES income_sources (id),
  expected_amount  NUMERIC(14,2) NOT NULL CHECK (expected_amount >= 0),
  expected_date    DATE,
  notes            TEXT,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_income_plans_period_source UNIQUE (year, month, income_source_id)
);
CREATE INDEX idx_income_plans_source ON income_plans (income_source_id);

-- ------------------------------------------------------------------ 13. payday_plans + items

CREATE TABLE payday_plans (
  id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year            SMALLINT      NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month           SMALLINT      NOT NULL CHECK (month BETWEEN 1 AND 12),
  payday_date     DATE          NOT NULL,
  expected_income NUMERIC(14,2) NOT NULL CHECK (expected_income >= 0),
  notes           TEXT,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_payday_plans_period ON payday_plans (year, month);
CREATE INDEX idx_payday_plans_date ON payday_plans (payday_date);

CREATE TABLE payday_plan_items (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payday_plan_id INTEGER       NOT NULL REFERENCES payday_plans (id) ON DELETE CASCADE,
  title          TEXT          NOT NULL CHECK (length(btrim(title)) > 0),
  amount         NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  category_id    INTEGER       REFERENCES expense_categories (id),
  wallet_id      INTEGER       REFERENCES wallets (id),
  sort_order     INTEGER       NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_payday_plan_items_plan ON payday_plan_items (payday_plan_id);

-- ------------------------------------------------------------------ 14. gold_transactions

CREATE TABLE gold_transactions (
  id                   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date                 DATE          NOT NULL,
  type                 TEXT          NOT NULL CHECK (type IN ('buy', 'sell')),
  karat                SMALLINT      NOT NULL CHECK (karat IN (18, 21, 22, 24)),
  weight_grams         NUMERIC(12,3) NOT NULL CHECK (weight_grams > 0),
  price_per_gram       NUMERIC(14,2) NOT NULL CHECK (price_per_gram > 0),
  workmanship_per_gram NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (workmanship_per_gram >= 0),
  total_amount         NUMERIC(14,2) NOT NULL CHECK (total_amount > 0),
  wallet_id            INTEGER       REFERENCES wallets (id),
  description          TEXT,
  notes                TEXT,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_gold_transactions_date ON gold_transactions (date);
CREATE INDEX idx_gold_transactions_karat ON gold_transactions (karat, date);
CREATE INDEX idx_gold_transactions_wallet ON gold_transactions (wallet_id);

-- ------------------------------------------------------------------ 15. gold_pricing

CREATE TABLE gold_pricing (
  id                  INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date                DATE          NOT NULL,
  karat               SMALLINT      NOT NULL CHECK (karat IN (18, 21, 22, 24)),
  buy_price_per_gram  NUMERIC(14,2) NOT NULL CHECK (buy_price_per_gram > 0),
  sell_price_per_gram NUMERIC(14,2) NOT NULL CHECK (sell_price_per_gram > 0),
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_gold_pricing_date_karat UNIQUE (date, karat)
);
CREATE INDEX idx_gold_pricing_karat_date ON gold_pricing (karat, date DESC);

-- ------------------------------------------------------------------ 16. bank_certificates

CREATE TABLE bank_certificates (
  id                   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bank_name            TEXT          NOT NULL CHECK (length(btrim(bank_name)) > 0),
  name                 TEXT          NOT NULL CHECK (length(btrim(name)) > 0),
  certificate_number   TEXT,
  principal            NUMERIC(14,2) NOT NULL CHECK (principal > 0),
  annual_rate_percent  NUMERIC(7,4)  NOT NULL CHECK (annual_rate_percent > 0 AND annual_rate_percent <= 100),
  start_date           DATE          NOT NULL,
  maturity_date        DATE          NOT NULL,
  payout_frequency     TEXT          NOT NULL
                       CHECK (payout_frequency IN ('monthly', 'quarterly', 'semi_annual', 'annual', 'at_maturity')),
  wallet_id            INTEGER       REFERENCES wallets (id),
  status               TEXT          NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active', 'matured', 'redeemed')),
  redeemed_date        DATE,
  redemption_wallet_id INTEGER       REFERENCES wallets (id),
  notes                TEXT,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_bank_certificates_dates CHECK (maturity_date > start_date),
  CONSTRAINT chk_bank_certificates_redemption CHECK (
    (status = 'redeemed') = (redeemed_date IS NOT NULL)
    AND (redemption_wallet_id IS NULL OR redeemed_date IS NOT NULL)
  )
);
CREATE INDEX idx_bank_certificates_start_date ON bank_certificates (start_date);
CREATE INDEX idx_bank_certificates_maturity_date ON bank_certificates (maturity_date);
CREATE INDEX idx_bank_certificates_status ON bank_certificates (status);

-- ------------------------------------------------------------------ 17. certificate_returns

CREATE TABLE certificate_returns (
  id                    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  certificate_id        INTEGER       NOT NULL REFERENCES bank_certificates (id),
  sequence              SMALLINT      NOT NULL CHECK (sequence >= 1),
  due_date              DATE          NOT NULL,
  amount                NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  status                TEXT          NOT NULL DEFAULT 'expected' CHECK (status IN ('expected', 'received')),
  received_date         DATE,
  income_transaction_id INTEGER       UNIQUE REFERENCES income_transactions (id),
  notes                 TEXT,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_certificate_returns_sequence UNIQUE (certificate_id, sequence),
  CONSTRAINT chk_certificate_returns_received CHECK (
    (status = 'received') = (received_date IS NOT NULL AND income_transaction_id IS NOT NULL)
  )
);
CREATE INDEX idx_certificate_returns_due_date ON certificate_returns (due_date);
CREATE INDEX idx_certificate_returns_status ON certificate_returns (status);

-- ------------------------------------------------------------------ triggers

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'settings', 'expense_categories', 'wallets', 'income_sources',
    'income_transactions', 'expense_transactions', 'wallet_transfers',
    'loans', 'loan_repayments', 'debts', 'debt_repayments',
    'associations', 'association_payments', 'budgets', 'income_plans',
    'payday_plans', 'payday_plan_items', 'gold_transactions', 'gold_pricing',
    'bank_certificates', 'certificate_returns'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER trg_%1$s_updated_at BEFORE UPDATE ON %1$I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
    EXECUTE format(
      'CREATE TRIGGER trg_%1$s_audit AFTER UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
  END LOOP;
END
$$;

-- ------------------------------------------------------------------ ledger view

-- Every movement of money into or out of a wallet, as a positive magnitude.
-- The sign of each kind is defined once, in the shared financial engine
-- (WALLET_MOVEMENT_EFFECT). Association installments and received certificate
-- returns flow through their linked expense/income rows.
CREATE VIEW wallet_movements AS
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
         id, wallet_id, date, total_amount, description, created_at
    FROM gold_transactions WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_purchase', id, wallet_id, start_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_redemption', id, redemption_wallet_id, redeemed_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE redemption_wallet_id IS NOT NULL AND redeemed_date IS NOT NULL;
`,
};
