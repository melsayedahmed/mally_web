import type { Migration } from './types';

/**
 * Two-factor sign-in (security audit 2026-11-29, H4): an authenticator app (TOTP, RFC 6238) and single-use
 * recovery codes. Required for administrators (production), optional for everyone else.
 *
 * - user_mfa: the account's authenticator secret, ENCRYPTED (AES-256-GCM, MFA_ENCRYPTION_KEY, lib/secret-box.ts), so
 *   a database dump or a backup alone cannot produce codes; enabled_at NULL while enrolment is not confirmed;
 *   last_step: the last time step accepted, so a code works once.
 * - user_mfa_recovery_codes: SHA-256 of each code (they are random, 50 bits); used_at once used.
 * - mfa_challenges: the step between a right password and the code (a random token, stored as its SHA-256; minutes;
 *   few attempts). No session exists until the second factor is given.
 * - sessions.mfa_at: when this session last proved the second factor (sign-in or a re-check), for administrators'
 *   sensitive actions.
 * Auth tables: not reachable by the app role; removed with their account. No existing row changes.
 */
export const migration: Migration = {
  id: '0125_mfa',
  sql: /* sql */ `
CREATE TABLE user_mfa (
  user_id    INTEGER     PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  secret_enc TEXT        NOT NULL CHECK (secret_enc ~ '^v1\\.[0-9a-f]{8}\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$'),
  enabled_at TIMESTAMPTZ,
  last_step  BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_mfa_recovery_codes (
  id         BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash  TEXT        NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);

CREATE TABLE mfa_challenges (
  token_hash TEXT        PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  attempts   SMALLINT    NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  device     TEXT        CHECK (length(device) <= 120),
  location   TEXT        CHECK (length(location) <= 120),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_mfa_challenges_user ON mfa_challenges (user_id);

ALTER TABLE sessions ADD COLUMN mfa_at TIMESTAMPTZ;

-- The runtime role (0124) gets these through the default privileges of the role running the migrations; stated
-- explicitly too, so it never depends on who ran them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mally_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON user_mfa, user_mfa_recovery_codes, mfa_challenges TO mally_runtime;
    GRANT USAGE, SELECT ON SEQUENCE user_mfa_recovery_codes_id_seq TO mally_runtime;
  END IF;
END $$;
`,
};
