import type { Migration } from './types';

/**
 * Linked devices (the native home-screen widget) and idempotent income.
 *
 * - device_tokens: a revocable, quick-entry-only credential a signed-in
 *   account issues to its own phone. Only its SHA-256 hash is stored (like
 *   sessions); the token itself is shown to the device once. An account
 *   table: not granted to pfm_app, so user requests can never read it.
 *   It reaches only the quick-entry routes (list wallets / categories /
 *   income sources, add one income or expense through the existing
 *   services) — never the rest of the API. It ends when revoked, after 365
 *   days, after 90 days unused, or when the password changes.
 * - income_transactions.request_id: like expenses (0036), a retried create
 *   returns the income already recorded instead of adding it twice.
 * Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0071_device_tokens',
  sql: /* sql */ `
CREATE TABLE device_tokens (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash   TEXT        NOT NULL UNIQUE,
  user_id      INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         TEXT        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  platform     TEXT        NOT NULL CHECK (platform IN ('android', 'ios')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_device_tokens_user ON device_tokens (user_id);

ALTER TABLE income_transactions ADD COLUMN request_id UUID;
CREATE UNIQUE INDEX uq_income_transactions_request ON income_transactions (user_id, request_id) WHERE request_id IS NOT NULL;
`,
};
