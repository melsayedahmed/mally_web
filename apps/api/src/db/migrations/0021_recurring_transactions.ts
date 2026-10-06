import type { Migration } from './types';

/**
 * Recurring transactions (no existing data is changed).
 *
 * - recurring_transactions: one schedule per row (income / expense /
 *   transfer, amount, wallet(s), category or source, frequency × interval,
 *   start / optional end date or count). next_index is the index of the next
 *   occurrence not yet handled; dates are computed from start_date + index
 *   in the API (packages/shared/src/recurring), so month-end dates never drift.
 * - recurring_occurrences: one row per handled occurrence date. The primary
 *   key (recurring_id, occurrence_date) is what makes generation idempotent:
 *   two runs racing for the same date can't both create a transaction.
 *   Generated transactions are ordinary records (editable / deletable); a
 *   deleted one is not recreated because its occurrence row remains.
 * - Both tables are user data: user_id defaults to the request's user, Row
 *   Level Security isolates them, and references to wallets / categories /
 *   sources are composite (user_id, id), so a rule can only point at the
 *   owner's own records.
 * - xp_rules: setting up a schedule earns XP once a month (so creating and
 *   deleting schedules can't be farmed); transactions a schedule creates
 *   automatically earn none (they are not user actions).
 */
export const migration: Migration = {
  id: '0021_recurring_transactions',
  sql: /* sql */ `
CREATE TABLE recurring_transactions (
  id               INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  kind             TEXT          NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
  name             TEXT          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  notes            TEXT          CHECK (length(notes) <= 1000),
  wallet_id        INTEGER       NOT NULL,
  to_wallet_id     INTEGER,
  category_id      INTEGER,
  income_source_id INTEGER,
  frequency        TEXT          NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
  interval_count   INTEGER       NOT NULL DEFAULT 1 CHECK (interval_count BETWEEN 1 AND 12),
  start_date       DATE          NOT NULL,
  end_date         DATE          CHECK (end_date IS NULL OR end_date >= start_date),
  max_occurrences  INTEGER       CHECK (max_occurrences IS NULL OR max_occurrences BETWEEN 1 AND 1000),
  auto_create      BOOLEAN       NOT NULL DEFAULT true,
  status           TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  next_index       INTEGER       NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  next_date        DATE,
  last_error       TEXT,
  last_run_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_recurring_transactions_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_recurring_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_recurring_to_wallet FOREIGN KEY (user_id, to_wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_recurring_category FOREIGN KEY (user_id, category_id) REFERENCES expense_categories (user_id, id),
  CONSTRAINT fk_recurring_income_source FOREIGN KEY (user_id, income_source_id) REFERENCES income_sources (user_id, id),
  -- Exactly the references each kind needs.
  CONSTRAINT ck_recurring_kind_refs CHECK (
    (kind = 'income'   AND income_source_id IS NOT NULL AND category_id IS NULL AND to_wallet_id IS NULL) OR
    (kind = 'expense'  AND category_id IS NOT NULL AND income_source_id IS NULL AND to_wallet_id IS NULL) OR
    (kind = 'transfer' AND to_wallet_id IS NOT NULL AND to_wallet_id <> wallet_id AND category_id IS NULL AND income_source_id IS NULL)
  ),
  CONSTRAINT ck_recurring_next CHECK ((status = 'ended') = (next_date IS NULL))
);
-- The daily job looks for due rules across accounts.
CREATE INDEX idx_recurring_due ON recurring_transactions (next_date) WHERE status = 'active';
CREATE INDEX idx_recurring_user ON recurring_transactions (user_id, status, next_date);
ALTER TABLE recurring_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recurring_transactions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON recurring_transactions TO pfm_app;
CREATE TRIGGER trg_recurring_transactions_updated_at BEFORE UPDATE ON recurring_transactions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_recurring_transactions_audit AFTER UPDATE OR DELETE ON recurring_transactions FOR EACH ROW EXECUTE FUNCTION audit_row_change();

CREATE TABLE recurring_occurrences (
  id               INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  recurring_id     INTEGER     NOT NULL,
  occurrence_index INTEGER     NOT NULL CHECK (occurrence_index >= 0),
  occurrence_date  DATE        NOT NULL,
  status           TEXT        NOT NULL CHECK (status IN ('created', 'pending', 'skipped', 'failed')),
  transaction_id   INTEGER,
  error            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_recurring_occurrence UNIQUE (recurring_id, occurrence_date),
  CONSTRAINT fk_recurring_occurrence_rule FOREIGN KEY (user_id, recurring_id) REFERENCES recurring_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_occurrence_transaction CHECK ((status = 'created') = (transaction_id IS NOT NULL))
);
CREATE INDEX idx_recurring_occurrences_rule ON recurring_occurrences (user_id, recurring_id, occurrence_date DESC);
CREATE INDEX idx_recurring_occurrences_pending ON recurring_occurrences (user_id, status) WHERE status = 'pending';
ALTER TABLE recurring_occurrences ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recurring_occurrences USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON recurring_occurrences TO pfm_app;
-- A pending occurrence is later confirmed (created) or skipped; a failed one can be retried.
GRANT UPDATE (status, transaction_id, error, updated_at) ON recurring_occurrences TO pfm_app;
CREATE TRIGGER trg_recurring_occurrences_updated_at BEFORE UPDATE ON recurring_occurrences FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO xp_rules (action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled)
VALUES ('recurring_created', 15, 'planning', 'monthly', NULL, NULL, NULL, true)
ON CONFLICT (action) DO NOTHING;
`,
};
