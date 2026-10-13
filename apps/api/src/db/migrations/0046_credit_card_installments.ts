import type { Migration } from './types';

/**
 * Credit-card installment plans (additive only: no existing row is changed).
 *
 * The purchase stays ONE expense on the card's ledger (its wallet), so budgets,
 * reports and the card's outstanding balance count it once. The plan's
 * interest and administrative fees are their own expenses on the same ledger
 * (kept apart). The plan decides only WHEN that debt is owed:
 *
 * - credit_card_installment_plans: the agreement's terms as the user entered
 *   them (method, rate and its basis, financing charge, fees, down payment,
 *   limit use, early-settlement interest policy) and the expenses it owns.
 * - credit_card_installments: the schedule — one line per installment (plus
 *   the down payment and an early-settlement line when there is one), each
 *   with principal / interest / fees, its billing date and due date, and the
 *   statement that billed it (statement cards). A billed line is history: it
 *   is never rewritten. Rescheduling or settling replaces only lines not
 *   billed yet (status 'replaced', kept); cancelling keeps every line.
 *   The live lines always add up to the plan's expenses.
 * - credit_card_installment_events: the plan's audit trail (created, edited,
 *   rescheduled, settled, cancelled, paid) with before / after details.
 *
 * Payments stay ordinary card repayments (transfers into the card's wallet),
 * applied oldest due first as before, so nothing is paid twice.
 */
export const migration: Migration = {
  id: '0046_credit_card_installments',
  sql: /* sql */ `
CREATE TABLE credit_card_installment_plans (
  id                    INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id               INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  card_id               INTEGER       NOT NULL,
  description           TEXT          NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  purchase_date         DATE          NOT NULL,
  purchase_amount       NUMERIC(14,2) NOT NULL CHECK (purchase_amount > 0),
  down_payment          NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (down_payment >= 0 AND down_payment < purchase_amount),
  installment_count     SMALLINT      NOT NULL CHECK (installment_count BETWEEN 1 AND 240),
  first_due_date        DATE          NOT NULL CHECK (first_due_date >= purchase_date),
  method                TEXT          NOT NULL CHECK (method IN ('interest_free', 'fixed_charge', 'flat_rate', 'reducing_balance')),
  rate                  NUMERIC(9,4)  CHECK (rate >= 0 AND rate <= 100),
  rate_basis            TEXT          CHECK (rate_basis IN ('monthly', 'annual_nominal', 'annual_effective')),
  finance_charge        NUMERIC(14,2) CHECK (finance_charge >= 0),
  fees                  NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  fees_timing           TEXT          NOT NULL DEFAULT 'first' CHECK (fees_timing IN ('first', 'spread')),
  limit_impact          TEXT          NOT NULL DEFAULT 'full' CHECK (limit_impact IN ('full', 'billed')),
  early_interest_policy TEXT          NOT NULL DEFAULT 'charge_all' CHECK (early_interest_policy IN ('charge_all', 'waive_unbilled')),
  purchase_expense_id   INTEGER,
  interest_expense_id   INTEGER,
  fees_expense_id       INTEGER,
  status                TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'settled', 'cancelled')),
  settled_on            DATE,
  cancelled_at          TIMESTAMPTZ,
  cancel_reason         TEXT          CHECK (length(cancel_reason) <= 300),
  notes                 TEXT          CHECK (length(notes) <= 1000),
  request_id            UUID,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_credit_card_installment_plans_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_credit_card_installment_plans_card FOREIGN KEY (user_id, card_id) REFERENCES credit_cards (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_credit_card_installment_plans_purchase FOREIGN KEY (user_id, purchase_expense_id) REFERENCES expense_transactions (user_id, id),
  CONSTRAINT fk_credit_card_installment_plans_interest FOREIGN KEY (user_id, interest_expense_id) REFERENCES expense_transactions (user_id, id),
  CONSTRAINT fk_credit_card_installment_plans_fees FOREIGN KEY (user_id, fees_expense_id) REFERENCES expense_transactions (user_id, id),
  -- A live plan always owns its purchase; a cancelled one owns nothing (its expenses were removed).
  CONSTRAINT chk_credit_card_installment_plans_expenses CHECK (
    (status = 'cancelled' AND purchase_expense_id IS NULL AND interest_expense_id IS NULL AND fees_expense_id IS NULL)
    OR (status <> 'cancelled' AND purchase_expense_id IS NOT NULL)),
  CONSTRAINT chk_credit_card_installment_plans_cancel CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL) AND (cancelled_at IS NULL OR cancel_reason IS NOT NULL)),
  CONSTRAINT chk_credit_card_installment_plans_settled CHECK ((status = 'settled') = (settled_on IS NOT NULL)),
  CONSTRAINT chk_credit_card_installment_plans_rate CHECK ((rate IS NULL) = (rate_basis IS NULL))
);
CREATE INDEX idx_credit_card_installment_plans_card ON credit_card_installment_plans (card_id, status);
CREATE UNIQUE INDEX uq_credit_card_installment_plans_request ON credit_card_installment_plans (user_id, request_id) WHERE request_id IS NOT NULL;
-- An expense belongs to at most one plan.
CREATE UNIQUE INDEX uq_credit_card_installment_plans_purchase ON credit_card_installment_plans (purchase_expense_id) WHERE purchase_expense_id IS NOT NULL;
CREATE UNIQUE INDEX uq_credit_card_installment_plans_interest ON credit_card_installment_plans (interest_expense_id) WHERE interest_expense_id IS NOT NULL;
CREATE UNIQUE INDEX uq_credit_card_installment_plans_fees ON credit_card_installment_plans (fees_expense_id) WHERE fees_expense_id IS NOT NULL;

CREATE TABLE credit_card_installments (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  plan_id      INTEGER       NOT NULL,
  number       SMALLINT      NOT NULL CHECK (number >= 0),
  kind         TEXT          NOT NULL CHECK (kind IN ('down_payment', 'installment', 'settlement')),
  billing_date DATE          NOT NULL,
  due_date     DATE          NOT NULL CHECK (due_date >= billing_date),
  principal    NUMERIC(14,2) NOT NULL CHECK (principal >= 0),
  interest     NUMERIC(14,2) NOT NULL CHECK (interest >= 0),
  fees         NUMERIC(14,2) NOT NULL CHECK (fees >= 0),
  statement_id INTEGER,
  status       TEXT          NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'replaced', 'cancelled')),
  replaced_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_credit_card_installments_amount CHECK (principal + interest + fees > 0),
  CONSTRAINT chk_credit_card_installments_replaced CHECK ((status = 'replaced') = (replaced_at IS NOT NULL)),
  -- A line on a closed statement is history: it stays live.
  CONSTRAINT chk_credit_card_installments_billed CHECK (statement_id IS NULL OR status <> 'replaced'),
  CONSTRAINT fk_credit_card_installments_plan FOREIGN KEY (user_id, plan_id) REFERENCES credit_card_installment_plans (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_credit_card_installments_statement FOREIGN KEY (user_id, statement_id) REFERENCES credit_card_statements (user_id, id)
);
CREATE UNIQUE INDEX uq_credit_card_installments_number ON credit_card_installments (plan_id, number) WHERE status = 'scheduled';
CREATE INDEX idx_credit_card_installments_plan ON credit_card_installments (plan_id, number);
CREATE INDEX idx_credit_card_installments_statement ON credit_card_installments (statement_id) WHERE statement_id IS NOT NULL;

CREATE TABLE credit_card_installment_events (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  plan_id    INTEGER     NOT NULL,
  kind       TEXT        NOT NULL CHECK (kind IN ('created', 'edited', 'rescheduled', 'settled', 'cancelled', 'paid')),
  line_id    INTEGER,
  detail     JSONB       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_credit_card_installment_events_plan FOREIGN KEY (user_id, plan_id) REFERENCES credit_card_installment_plans (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_credit_card_installment_events_plan ON credit_card_installment_events (plan_id, id);
-- One "paid" event per line (a payment notice is sent once).
CREATE UNIQUE INDEX uq_credit_card_installment_events_paid ON credit_card_installment_events (line_id) WHERE kind = 'paid';

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_card_installment_plans', 'credit_card_installments', 'credit_card_installment_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
-- Plans are kept (cancelled, never deleted on their own); lines are only billed, replaced or cancelled; events are append-only.
GRANT SELECT, INSERT, UPDATE ON credit_card_installment_plans TO pfm_app;
GRANT SELECT, INSERT ON credit_card_installments TO pfm_app;
GRANT UPDATE (statement_id, status, replaced_at) ON credit_card_installments TO pfm_app;
GRANT SELECT, INSERT ON credit_card_installment_events TO pfm_app;

CREATE TRIGGER trg_credit_card_installment_plans_updated_at BEFORE UPDATE ON credit_card_installment_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_credit_card_installment_plans_audit AFTER UPDATE OR DELETE ON credit_card_installment_plans FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_credit_card_installments_audit AFTER UPDATE OR DELETE ON credit_card_installments FOR EACH ROW EXECUTE FUNCTION audit_row_change();
`,
};
