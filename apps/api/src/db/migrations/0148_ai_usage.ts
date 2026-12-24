import type { Migration } from './types';

/**
 * Assistant usage (2026-12-24): one row per question the assistant was asked — never its text — so the daily
 * allowance holds even after a conversation is deleted, and the admin sees how much of the provider's daily
 * request quota (shared by every account) is used.
 *
 * - ai_usage: the account's own rows (row level security like every user table): how many requests went to the
 *   provider for the question, how many of them failed, whether it was answered, and the tokens. The app role
 *   can read and add rows but never change or delete them; deleting the account removes them.
 *
 * Additive only: one new table.
 */
export const migration: Migration = {
  id: '0148_ai_usage',
  sql: /* sql */ `
CREATE TABLE ai_usage (
  id          BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  requests    SMALLINT    NOT NULL CHECK (requests BETWEEN 0 AND 50),
  failed      SMALLINT    NOT NULL DEFAULT 0 CHECK (failed BETWEEN 0 AND requests),
  answered    BOOLEAN     NOT NULL,
  tokens      INTEGER     NOT NULL DEFAULT 0 CHECK (tokens >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_usage_user ON ai_usage (user_id, created_at);
CREATE INDEX idx_ai_usage_created ON ai_usage (created_at);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_usage USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON ai_usage TO pfm_app;
`,
};
