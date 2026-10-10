import type { Migration } from './types';

/**
 * Credit cards (no existing data changes).
 *
 * A card is one credit_cards row plus its own wallet of type "card" (1:1).
 * That wallet is the card's ledger, read through wallet_movements like every
 * other wallet: a purchase is an ordinary expense on it (counted once in
 * budgets and reports, no cash wallet touched); a repayment is a transfer to
 * it from another wallet (a liability settlement, not an expense). Two cards
 * never share a wallet (unique), so balances, purchases, statements and
 * payments are independent per card by construction.
 *
 * - credit_cards: the card's own settings — limit, repayment mode
 *   (purchase_days / statement) and its rules, minimum payment, reminder
 *   stages, utilization thresholds, over-limit policy, optional last four
 *   digits (never a full number, CVV or PIN), status.
 * - credit_card_statements: closed statements (statement mode), kept as
 *   closed: period, due date, balance and minimum payment never change once
 *   written; one per card and closing date (unique), so generating them again
 *   creates nothing.
 * - credit_card_charges: each movement out of a card's ledger (purchase,
 *   cash withdrawal, fee) with the dates and rule it was given: its own due
 *   date in purchase_days mode, the statement that billed it in statement
 *   mode — so changing a card's settings never rewrites existing charges or
 *   statements. request_id makes a retried purchase return the same record.
 *
 * Every table is user data (Row Level Security, same-user composite foreign
 * keys, user_id from the request).
 */
export const migration: Migration = {
  id: '0034_credit_cards',
  sql: /* sql */ `
CREATE TABLE credit_cards (
  id                     INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  wallet_id              INTEGER       NOT NULL,
  name                   TEXT          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  issuer                 TEXT          CHECK (length(issuer) <= 60),
  last_four              CHAR(4)       CHECK (last_four ~ '^[0-9]{4}$'),
  credit_limit           NUMERIC(14,2) NOT NULL CHECK (credit_limit > 0),
  repayment_mode         TEXT          NOT NULL CHECK (repayment_mode IN ('purchase_days', 'statement')),
  repayment_days         SMALLINT      CHECK (repayment_days BETWEEN 1 AND 120),
  purchase_day_counts    BOOLEAN       NOT NULL DEFAULT false,
  statement_closing_day  SMALLINT      CHECK (statement_closing_day BETWEEN 1 AND 31),
  due_rule               TEXT          CHECK (due_rule IN ('days_after_close', 'fixed_day')),
  payment_due_days       SMALLINT      CHECK (payment_due_days BETWEEN 1 AND 60),
  payment_due_day        SMALLINT      CHECK (payment_due_day BETWEEN 1 AND 31),
  min_payment_type       TEXT          NOT NULL DEFAULT 'none' CHECK (min_payment_type IN ('none', 'fixed', 'percent')),
  min_payment_value      NUMERIC(14,2) CHECK (min_payment_value > 0),
  reminder_days          JSONB         NOT NULL DEFAULT '[3, 1, 0, -1]' CHECK (jsonb_typeof(reminder_days) = 'array'),
  utilization_thresholds JSONB         NOT NULL DEFAULT '[70, 85, 95]' CHECK (jsonb_typeof(utilization_thresholds) = 'array'),
  over_limit_policy      TEXT          NOT NULL DEFAULT 'block' CHECK (over_limit_policy IN ('block', 'warn')),
  initial_due_date       DATE,
  status                 TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'archived')),
  notes                  TEXT          CHECK (length(notes) <= 1000),
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_credit_cards_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_credit_cards_wallet UNIQUE (wallet_id),
  CONSTRAINT fk_credit_cards_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  -- Each mode has exactly its own rules (never combined).
  CONSTRAINT chk_credit_cards_mode CHECK (
    (repayment_mode = 'purchase_days' AND repayment_days IS NOT NULL AND statement_closing_day IS NULL AND due_rule IS NULL)
    OR (repayment_mode = 'statement' AND repayment_days IS NULL AND statement_closing_day IS NOT NULL AND (
         (due_rule = 'days_after_close' AND payment_due_days IS NOT NULL) OR (due_rule = 'fixed_day' AND payment_due_day IS NOT NULL)))
  ),
  CONSTRAINT chk_credit_cards_min_payment CHECK ((min_payment_type = 'none') = (min_payment_value IS NULL))
);
CREATE INDEX idx_credit_cards_user ON credit_cards (user_id, status);

CREATE TABLE credit_card_statements (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  card_id         INTEGER       NOT NULL,
  period_start    DATE          NOT NULL,
  period_end      DATE          NOT NULL CHECK (period_end >= period_start),
  due_date        DATE          NOT NULL CHECK (due_date >= period_end),
  balance         NUMERIC(14,2) NOT NULL CHECK (balance >= 0),
  minimum_payment NUMERIC(14,2) CHECK (minimum_payment >= 0),
  closed_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_credit_card_statements_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_credit_card_statements_period UNIQUE (card_id, period_end),
  CONSTRAINT fk_credit_card_statements_card FOREIGN KEY (user_id, card_id) REFERENCES credit_cards (user_id, id) ON DELETE CASCADE
);

CREATE TABLE credit_card_charges (
  id                  INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  card_id             INTEGER     NOT NULL,
  movement_kind       TEXT        NOT NULL CHECK (movement_kind ~ '^[a-z_]{1,40}$'),
  source_id           INTEGER     NOT NULL,
  charge_date         DATE        NOT NULL,
  -- Billing date: the charge date, or the day it was recorded when that was later (a back-dated purchase is billed on the next statement).
  posting_date        DATE        NOT NULL CHECK (posting_date >= charge_date),
  due_date            DATE,
  days_used           SMALLINT,
  purchase_day_counts BOOLEAN,
  statement_id        INTEGER,
  request_id          UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_credit_card_charges_source UNIQUE (card_id, movement_kind, source_id),
  CONSTRAINT fk_credit_card_charges_card FOREIGN KEY (user_id, card_id) REFERENCES credit_cards (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_credit_card_charges_statement FOREIGN KEY (user_id, statement_id) REFERENCES credit_card_statements (user_id, id)
);
CREATE UNIQUE INDEX uq_credit_card_charges_request ON credit_card_charges (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX idx_credit_card_charges_statement ON credit_card_charges (statement_id) WHERE statement_id IS NOT NULL;
CREATE INDEX idx_credit_card_charges_source ON credit_card_charges (movement_kind, source_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_cards', 'credit_card_statements', 'credit_card_charges'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON credit_cards, credit_card_charges TO pfm_app;
-- A closed statement is history: written once, never changed.
GRANT SELECT, INSERT ON credit_card_statements TO pfm_app;
CREATE TRIGGER trg_credit_cards_updated_at BEFORE UPDATE ON credit_cards FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_credit_cards_audit AFTER UPDATE OR DELETE ON credit_cards FOR EACH ROW EXECUTE FUNCTION audit_row_change();
`,
};
