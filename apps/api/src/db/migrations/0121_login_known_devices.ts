import type { Migration } from './types';

/**
 * Known sign-in devices (security audit 2026-11-29, M6: targeted account lockout).
 *
 * Until now a burst of wrong passwords for one email, from anywhere, blocked every sign-in to that account for
 * 15 minutes — so anyone who knew a member's email could keep them out. Now each successful sign-in (and the
 * registration) leaves a random device token in an HttpOnly cookie scoped to /api/auth; the database keeps only
 * its SHA-256. A device that presents a token of the account it signs in to is "known": the per-email limit,
 * which strangers' failures fill, does not apply to it (the per email+address limit still does). An attacker
 * cannot make one without the account's password.
 *
 * An auth table like sessions: not reachable by the app role, removed with its account (ON DELETE CASCADE),
 * and all of an account's tokens are dropped when its password is reset.
 */
export const migration: Migration = {
  id: '0121_login_known_devices',
  sql: /* sql */ `
CREATE TABLE login_known_devices (
  token_hash   TEXT        PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id      INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_login_known_devices_user ON login_known_devices (user_id, last_used_at DESC);
`,
};
