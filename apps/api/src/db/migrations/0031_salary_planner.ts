import type { Migration } from './types';

/**
 * Salary planner: a configurable salary schedule, salary deductions, and
 * planned vs. actual tracking for each payment (no existing data changes).
 *
 * - salary_schedules: one per user (none = the original plan: 1st & 16th
 *   from Income Planning). frequency, first expected date (anchor), slots
 *   (JSON: [{day, amount}] — the days of the month and each payment's
 *   amount), amount source, weekend rule, weekend days (JSON), how
 *   association installments enter the plan, and the default income source
 *   and wallet for receipts.
 * - salary_payments: a scheduled payment the user changed (its own expected
 *   date / amount, a note) or received. scheduled_date is the payment's
 *   identity; planned_date / planned_amount keep what the plan said, so a
 *   received payment stays in the history after the schedule changes.
 * - salary_receipts: the income transactions recording a payment's salary
 *   (one income belongs to at most one payment; deleting the income removes
 *   the receipt, so the payment shows as not received again).
 * - salary_deductions: planned amounts taken from salary payments — fixed,
 *   percentage of gross or net, or variable; when they apply; what paying
 *   them records (nothing, an expense, a transfer, a debt repayment). A
 *   deduction linked to a recurring transaction (at most one per recurring
 *   transaction) is that transaction in the plan, so it is never counted
 *   twice; deleting the recurring transaction deletes the link.
 * - salary_deduction_amounts: the amount of a variable deduction for one
 *   due date.
 * - salary_deduction_payments: a deduction paid for a due date (one per due
 *   date) and the transaction recorded for it; deleting that transaction
 *   removes the payment, so it shows as unpaid again. Editing a deduction
 *   never changes recorded transactions.
 * - recurring_transactions.include_in_salary_plan: the user may leave a
 *   recurring transaction out of the plan (included by default).
 *
 * Every table is user data: user_id defaults to the request's user, Row
 * Level Security isolates it, and every reference is a same-user composite
 * foreign key.
 */
export const migration: Migration = {
  id: '0031_salary_planner',
  sql: /* sql */ `
ALTER TABLE debt_repayments ADD CONSTRAINT uq_debt_repayments_user_id UNIQUE (user_id, id);

CREATE TABLE salary_schedules (
  id                 INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  frequency          TEXT        NOT NULL CHECK (frequency IN ('monthly', 'semi_monthly', 'weekly', 'biweekly', 'custom')),
  anchor_date        DATE        NOT NULL,
  slots              JSONB       NOT NULL CHECK (jsonb_typeof(slots) = 'array' AND jsonb_array_length(slots) BETWEEN 1 AND 4),
  amount_source      TEXT        NOT NULL DEFAULT 'per_payment' CHECK (amount_source IN ('per_payment', 'income_plan')),
  weekend_rule       TEXT        NOT NULL DEFAULT 'none' CHECK (weekend_rule IN ('none', 'previous', 'next')),
  weekend_days       JSONB       NOT NULL DEFAULT '[5, 6]' CHECK (jsonb_typeof(weekend_days) = 'array'),
  association_timing TEXT        NOT NULL DEFAULT 'first_payment' CHECK (association_timing IN ('first_payment', 'due_date', 'none')),
  income_source_id   INTEGER,
  wallet_id          INTEGER,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_schedules_user UNIQUE (user_id),
  CONSTRAINT fk_salary_schedules_income_source FOREIGN KEY (user_id, income_source_id) REFERENCES income_sources (user_id, id),
  CONSTRAINT fk_salary_schedules_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id)
);

CREATE TABLE salary_payments (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  scheduled_date  DATE          NOT NULL,
  expected_date   DATE,
  expected_amount NUMERIC(14,2) CHECK (expected_amount >= 0),
  note            TEXT          CHECK (length(note) <= 300),
  planned_date    DATE          NOT NULL,
  planned_amount  NUMERIC(14,2) CHECK (planned_amount >= 0),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_payments_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_salary_payments_date UNIQUE (user_id, scheduled_date)
);

CREATE TABLE salary_receipts (
  id                    INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id               INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  salary_payment_id     INTEGER     NOT NULL,
  income_transaction_id INTEGER     NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_receipts_income UNIQUE (income_transaction_id),
  CONSTRAINT fk_salary_receipts_payment FOREIGN KEY (user_id, salary_payment_id) REFERENCES salary_payments (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_salary_receipts_income FOREIGN KEY (user_id, income_transaction_id) REFERENCES income_transactions (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_salary_receipts_payment ON salary_receipts (salary_payment_id);

CREATE TABLE salary_deductions (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name            TEXT          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  kind            TEXT          NOT NULL CHECK (kind IN ('fixed', 'percent_gross', 'percent_net', 'variable')),
  amount          NUMERIC(14,2) CHECK (amount > 0),
  percent         NUMERIC(7,4)  CHECK (percent > 0 AND percent <= 100),
  timing          TEXT          NOT NULL CHECK (timing IN ('every_payment', 'first_payment_of_month', 'second_payment_of_month', 'day_of_month', 'once')),
  day_of_month    SMALLINT      CHECK (day_of_month BETWEEN 1 AND 31),
  interval_months SMALLINT      NOT NULL DEFAULT 1 CHECK (interval_months BETWEEN 1 AND 12),
  start_date      DATE          NOT NULL,
  end_date        DATE          CHECK (end_date IS NULL OR end_date >= start_date),
  is_active       BOOLEAN       NOT NULL DEFAULT true,
  action          TEXT          NOT NULL DEFAULT 'none' CHECK (action IN ('none', 'expense', 'transfer', 'debt_repayment')),
  wallet_id       INTEGER,
  category_id     INTEGER,
  to_wallet_id    INTEGER,
  debt_id         INTEGER,
  recurring_id    INTEGER,
  notes           TEXT          CHECK (length(notes) <= 500),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_deductions_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_salary_deductions_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_salary_deductions_category FOREIGN KEY (user_id, category_id) REFERENCES expense_categories (user_id, id),
  CONSTRAINT fk_salary_deductions_to_wallet FOREIGN KEY (user_id, to_wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_salary_deductions_debt FOREIGN KEY (user_id, debt_id) REFERENCES debts (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_salary_deductions_recurring FOREIGN KEY (user_id, recurring_id) REFERENCES recurring_transactions (user_id, id) ON DELETE CASCADE,
  -- What each kind, timing and action needs (a linked deduction takes everything from its recurring transaction).
  CONSTRAINT chk_salary_deductions_shape CHECK (
    recurring_id IS NOT NULL OR (
      (kind <> 'fixed' OR amount IS NOT NULL)
      AND (kind NOT IN ('percent_gross', 'percent_net') OR percent IS NOT NULL)
      AND (timing <> 'day_of_month' OR day_of_month IS NOT NULL)
      AND (action <> 'expense' OR category_id IS NOT NULL)
      AND (action <> 'transfer' OR (to_wallet_id IS NOT NULL AND to_wallet_id IS DISTINCT FROM wallet_id))
      AND (action <> 'debt_repayment' OR debt_id IS NOT NULL)
    )
  )
);
CREATE UNIQUE INDEX uq_salary_deductions_recurring ON salary_deductions (recurring_id) WHERE recurring_id IS NOT NULL;
CREATE INDEX idx_salary_deductions_user ON salary_deductions (user_id, is_active);

CREATE TABLE salary_deduction_amounts (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  deduction_id INTEGER       NOT NULL,
  due_date     DATE          NOT NULL,
  amount       NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_deduction_amounts UNIQUE (deduction_id, due_date),
  CONSTRAINT fk_salary_deduction_amounts_deduction FOREIGN KEY (user_id, deduction_id) REFERENCES salary_deductions (user_id, id) ON DELETE CASCADE
);

CREATE TABLE salary_deduction_payments (
  id                     INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  deduction_id           INTEGER       NOT NULL,
  due_date               DATE          NOT NULL,
  paid_date              DATE          NOT NULL,
  amount                 NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  expense_transaction_id INTEGER,
  transfer_id            INTEGER,
  debt_repayment_id      INTEGER,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_deduction_payments UNIQUE (deduction_id, due_date),
  CONSTRAINT chk_salary_deduction_payments_one_transaction CHECK (num_nonnulls(expense_transaction_id, transfer_id, debt_repayment_id) <= 1),
  CONSTRAINT fk_salary_deduction_payments_deduction FOREIGN KEY (user_id, deduction_id) REFERENCES salary_deductions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_salary_deduction_payments_expense FOREIGN KEY (user_id, expense_transaction_id) REFERENCES expense_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_salary_deduction_payments_transfer FOREIGN KEY (user_id, transfer_id) REFERENCES wallet_transfers (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_salary_deduction_payments_debt_repayment FOREIGN KEY (user_id, debt_repayment_id) REFERENCES debt_repayments (user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_salary_deduction_payments_expense ON salary_deduction_payments (expense_transaction_id) WHERE expense_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_salary_deduction_payments_transfer ON salary_deduction_payments (transfer_id) WHERE transfer_id IS NOT NULL;
CREATE UNIQUE INDEX uq_salary_deduction_payments_debt_repayment ON salary_deduction_payments (debt_repayment_id) WHERE debt_repayment_id IS NOT NULL;

ALTER TABLE recurring_transactions ADD COLUMN include_in_salary_plan BOOLEAN NOT NULL DEFAULT true;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['salary_schedules', 'salary_payments', 'salary_receipts', 'salary_deductions', 'salary_deduction_amounts', 'salary_deduction_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pfm_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['salary_schedules', 'salary_payments', 'salary_deductions', 'salary_deduction_amounts'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', 'trg_' || t || '_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['salary_schedules', 'salary_deductions'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', 'trg_' || t || '_audit', t);
  END LOOP;
END $$;
`,
};
