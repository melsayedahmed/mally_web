import type { Migration } from './types';

/**
 * «عم فلوس»: a short AI comment on each expense, a few minutes after it is recorded.
 *
 * Additive only. Off for every account until its owner turns it on.
 * - uncle_money_settings: one row per account (on/off, tone, when it was turned on: only expenses recorded after
 *   that are commented).
 * - uncle_money_comments: one row per expense handled (sent, skipped and why, or failed), with the AI tokens it
 *   used — so an expense is never commented twice, the daily cap is counted, and the tokens count in the AI
 *   assistant's daily budget. Written by the server only; the account reads its own.
 * The comment itself is an ordinary notification (type uncle_money, deduplicated per expense).
 */
export const migration: Migration = {
  id: '0139_uncle_money',
  sql: /* sql */ `
CREATE TABLE uncle_money_settings (
  user_id     INTEGER     PRIMARY KEY DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  enabled     BOOLEAN     NOT NULL DEFAULT false,
  tone        TEXT        NOT NULL DEFAULT 'honest' CHECK (tone IN ('gentle', 'honest', 'ruthless')),
  enabled_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR enabled_at IS NOT NULL)
);
CREATE TRIGGER trg_uncle_money_settings_updated_at BEFORE UPDATE ON uncle_money_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE uncle_money_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON uncle_money_settings USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON uncle_money_settings TO pfm_app;

CREATE TABLE uncle_money_comments (
  id             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expense_id     INTEGER     NOT NULL,
  status         TEXT        NOT NULL CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  reason         TEXT        CHECK (length(reason) <= 40),
  tone           TEXT        CHECK (tone IN ('gentle', 'honest', 'ruthless')),
  input_tokens   INTEGER     NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens  INTEGER     NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_uncle_money_comments_expense UNIQUE (user_id, expense_id)
);
CREATE INDEX idx_uncle_money_comments_user_day ON uncle_money_comments (user_id, created_at DESC);
ALTER TABLE uncle_money_comments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON uncle_money_comments USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT ON uncle_money_comments TO pfm_app;

-- The scheduler looks for recent expenses.
CREATE INDEX idx_expense_transactions_created ON expense_transactions (created_at);
`,
};
