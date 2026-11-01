import type { Migration } from './types';

/**
 * Life Events Planner («مخطط المناسبات الكبرى», Financial Lab — Pro): a
 * wedding, a home, a car, a trip, a business… packages/shared/src/life-events.ts
 * has the rules and figures.
 *
 * - life_events: one row per event — its cost (target_amount: the cost in
 *   simple planning, the budget in advanced), currency, target date, the
 *   amount the user already had for it (initial_amount, as they stated it: no
 *   wallet moved), an optional wallet the money is kept in, priority and the
 *   inflation assumption. Paused, completed and cancelled events keep their
 *   row and history.
 * - life_event_items: the cost items of advanced planning (planned amount,
 *   priority, expected date, intended payment method).
 * - life_event_plans + life_event_funding_sources: funding plans to compare
 *   (cash, down payment and installments, postponement, alternatives) and
 *   their sources — assumptions only: nothing in them is money that moved. A
 *   source in another currency keeps the rate the user gave with it. At most
 *   one plan per event is the active one.
 * - life_event_entries: what actually happened — contributions, withdrawals
 *   and payments. An entry either only records the amount, or points to the
 *   real transaction created with it after the user confirmed: a wallet
 *   transfer (contribution/withdrawal — never an expense) or an expense
 *   (payment). Deleting that transaction anywhere deletes the entry with it,
 *   so an event never claims money no wallet moved. request_id makes a
 *   retried submission record nothing twice.
 *
 * Unrelated to financial_goals (0094, the retired savings goals — kept as
 * they are). Every table is the user's own (row-level security) and audited
 * like the other user tables. Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0095_life_events',
  sql: /* sql */ `
CREATE TABLE life_events (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name           TEXT          NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description    TEXT          CHECK (char_length(description) <= 1000),
  template       TEXT          NOT NULL CHECK (template IN ('marriage', 'home_purchase', 'home_furnishing', 'home_renovation', 'car', 'travel', 'business', 'custom')),
  mode           TEXT          NOT NULL DEFAULT 'simple' CHECK (mode IN ('simple', 'advanced')),
  target_amount  NUMERIC(14,2) NOT NULL CHECK (target_amount > 0),
  currency       CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  target_date    DATE          NOT NULL,
  initial_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (initial_amount >= 0),
  wallet_id      INTEGER,
  priority       TEXT          NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  inflation_rate NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (inflation_rate BETWEEN 0 AND 100),
  status         TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
  completed_on   DATE,
  cancelled_on   DATE,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_life_events_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_life_events_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT ck_life_events_completed CHECK ((status = 'completed') = (completed_on IS NOT NULL)),
  CONSTRAINT ck_life_events_cancelled CHECK ((status = 'cancelled') = (cancelled_on IS NOT NULL))
);
CREATE INDEX idx_life_events_user ON life_events (user_id, status);

CREATE TABLE life_event_items (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  event_id       INTEGER       NOT NULL,
  name           TEXT          NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  planned_amount NUMERIC(14,2) NOT NULL CHECK (planned_amount > 0),
  priority       TEXT          NOT NULL DEFAULT 'important' CHECK (priority IN ('essential', 'important', 'optional')),
  due_date       DATE,
  payment_method TEXT          NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'bank_transfer', 'card', 'installment', 'association', 'other')),
  notes          TEXT          CHECK (char_length(notes) <= 500),
  position       INTEGER       NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_life_event_items_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_life_event_items_event FOREIGN KEY (user_id, event_id) REFERENCES life_events (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_life_event_items_event ON life_event_items (event_id, position, id);

CREATE TABLE life_event_plans (
  id                 INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  event_id           INTEGER       NOT NULL,
  name               TEXT          NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  strategy           TEXT          NOT NULL CHECK (strategy IN ('cash', 'installment', 'postpone', 'custom')),
  postpone_months    INTEGER       CHECK (postpone_months BETWEEN 1 AND 60),
  down_payment       NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (down_payment >= 0),
  installment_months INTEGER       CHECK (installment_months BETWEEN 1 AND 120),
  financing_rate     NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (financing_rate BETWEEN 0 AND 100),
  is_active          BOOLEAN       NOT NULL DEFAULT false,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_life_event_plans_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_life_event_plans_event FOREIGN KEY (user_id, event_id) REFERENCES life_events (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_life_event_plans_postpone CHECK (strategy <> 'postpone' OR postpone_months IS NOT NULL),
  CONSTRAINT ck_life_event_plans_installment CHECK (strategy <> 'installment' OR installment_months IS NOT NULL)
);
CREATE INDEX idx_life_event_plans_event ON life_event_plans (event_id, id);
CREATE UNIQUE INDEX uq_life_event_plans_active ON life_event_plans (event_id) WHERE is_active;

CREATE TABLE life_event_funding_sources (
  id         INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  plan_id    INTEGER       NOT NULL,
  kind       TEXT          NOT NULL CHECK (kind IN ('monthly_income', 'existing_savings', 'association', 'bonus', 'asset_sale', 'installment', 'other')),
  label      TEXT          CHECK (char_length(label) <= 120),
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency   CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- 1 unit of the source's currency in the event's currency, as the user gave it (the service requires it when they differ).
  rate       NUMERIC(18,6) CHECK (rate > 0),
  frequency  TEXT          NOT NULL CHECK (frequency IN ('once', 'monthly')),
  start_date DATE          NOT NULL,
  months     INTEGER       CHECK (months BETWEEN 1 AND 120),
  position   INTEGER       NOT NULL DEFAULT 0,
  CONSTRAINT fk_life_event_funding_sources_plan FOREIGN KEY (user_id, plan_id) REFERENCES life_event_plans (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_life_event_funding_sources_months CHECK (frequency = 'monthly' OR months IS NULL)
);
CREATE INDEX idx_life_event_funding_sources_plan ON life_event_funding_sources (plan_id, position, id);

CREATE TABLE life_event_entries (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  event_id     INTEGER       NOT NULL,
  kind         TEXT          NOT NULL CHECK (kind IN ('contribution', 'withdrawal', 'payment')),
  amount       NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  date         DATE          NOT NULL,
  item_id      INTEGER,
  from_savings BOOLEAN       NOT NULL DEFAULT true,
  notes        TEXT          CHECK (char_length(notes) <= 500),
  transfer_id  INTEGER,
  expense_id   INTEGER,
  request_id   UUID,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_life_event_entries_event FOREIGN KEY (user_id, event_id) REFERENCES life_events (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_life_event_entries_item FOREIGN KEY (user_id, item_id) REFERENCES life_event_items (user_id, id),
  CONSTRAINT fk_life_event_entries_transfer FOREIGN KEY (user_id, transfer_id) REFERENCES wallet_transfers (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_life_event_entries_expense FOREIGN KEY (user_id, expense_id) REFERENCES expense_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_life_event_entries_transfer UNIQUE (transfer_id),
  CONSTRAINT uq_life_event_entries_expense UNIQUE (expense_id),
  CONSTRAINT uq_life_event_entries_request UNIQUE (user_id, request_id),
  CONSTRAINT ck_life_event_entries_item CHECK (kind = 'payment' OR item_id IS NULL),
  CONSTRAINT ck_life_event_entries_transfer CHECK (transfer_id IS NULL OR kind IN ('contribution', 'withdrawal')),
  CONSTRAINT ck_life_event_entries_expense CHECK (expense_id IS NULL OR kind = 'payment'),
  CONSTRAINT ck_life_event_entries_one_transaction CHECK (transfer_id IS NULL OR expense_id IS NULL)
);
CREATE INDEX idx_life_event_entries_event ON life_event_entries (event_id, date, id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['life_events', 'life_event_items', 'life_event_plans', 'life_event_funding_sources', 'life_event_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_audit AFTER UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
  END LOOP;
END $$;
CREATE TRIGGER trg_life_events_updated_at BEFORE UPDATE ON life_events FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_life_event_items_updated_at BEFORE UPDATE ON life_event_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_life_event_plans_updated_at BEFORE UPDATE ON life_event_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON life_events, life_event_items, life_event_plans, life_event_funding_sources TO pfm_app;
-- Entries are history: added, and deleted only to correct a mistake (never edited).
GRANT SELECT, INSERT, DELETE ON life_event_entries TO pfm_app;
`,
};
