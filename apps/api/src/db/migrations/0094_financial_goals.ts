import type { Migration } from './types';

/**
 * Savings goals («أهداف الادخار»): a car, a phone, an emergency fund…
 *
 * - financial_goals: one row per goal — name, description, target amount in
 *   one currency, optional target date, and an optional linked wallet (of the
 *   goal's currency: the service checks it). Paused, completed and cancelled
 *   goals keep their row and history; a goal is only deleted while it has no
 *   entries.
 * - financial_goal_entries: the goal's history — contributions and
 *   withdrawals, each in the goal's currency. The saved amount is always
 *   Σ contributions − Σ withdrawals, never typed in. An entry may move real
 *   money: then it points to the wallet transfer it recorded (to or from the
 *   linked wallet), and deleting that transfer deletes the entry with it, so
 *   a goal never claims money no wallet received. A transfer between the
 *   user's own wallets is never an expense. request_id makes a retried
 *   submission record nothing twice.
 *
 * Unrelated to savings_goals (0033), the emergency-fund target of the
 * challenges. Both tables are the user's own data (row-level security) and
 * audited like the other user tables. Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0094_financial_goals',
  sql: /* sql */ `
CREATE TABLE financial_goals (
  id            INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name          TEXT          NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description   TEXT          CHECK (char_length(description) <= 1000),
  target_amount NUMERIC(14,2) NOT NULL CHECK (target_amount > 0),
  currency      CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  target_date   DATE,
  wallet_id     INTEGER,
  status        TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
  completed_on  DATE,
  cancelled_on  DATE,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_financial_goals_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_financial_goals_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT ck_financial_goals_completed CHECK ((status = 'completed') = (completed_on IS NOT NULL)),
  CONSTRAINT ck_financial_goals_cancelled CHECK ((status = 'cancelled') = (cancelled_on IS NOT NULL))
);
CREATE INDEX idx_financial_goals_user ON financial_goals (user_id, status);

CREATE TABLE financial_goal_entries (
  id          INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  goal_id     INTEGER       NOT NULL,
  kind        TEXT          NOT NULL CHECK (kind IN ('contribution', 'withdrawal')),
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  date        DATE          NOT NULL,
  notes       TEXT          CHECK (char_length(notes) <= 500),
  transfer_id INTEGER,
  request_id  UUID,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_financial_goal_entries_goal FOREIGN KEY (user_id, goal_id) REFERENCES financial_goals (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_financial_goal_entries_transfer FOREIGN KEY (user_id, transfer_id) REFERENCES wallet_transfers (user_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_financial_goal_entries_transfer UNIQUE (transfer_id),
  CONSTRAINT uq_financial_goal_entries_request UNIQUE (user_id, request_id)
);
CREATE INDEX idx_financial_goal_entries_goal ON financial_goal_entries (goal_id, date, id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['financial_goals', 'financial_goal_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_audit AFTER UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
  END LOOP;
END $$;
CREATE TRIGGER trg_financial_goals_updated_at BEFORE UPDATE ON financial_goals FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Entries are history: added, and deleted only to correct a mistake (never edited).
GRANT SELECT, INSERT, UPDATE, DELETE ON financial_goals TO pfm_app;
GRANT SELECT, INSERT, DELETE ON financial_goal_entries TO pfm_app;
`,
};
