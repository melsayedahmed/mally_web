import type { Migration } from './types';

/**
 * Security hardening (no existing data is changed or removed).
 *
 * - sessions: a public id (so a user can list and revoke their sessions
 *   without ever seeing a token hash) and the device / approximate location
 *   recorded at sign-in.
 * - users.email_verified_at + email_verifications: single-use, expiring,
 *   hashed tokens (same model as password resets). Existing accounts start
 *   unverified; verification is not required to sign in.
 * - security_events: a platform-level security log (sign-ins and failures,
 *   password changes and resets, session revocation, email verification,
 *   account deletion, admin actions, rate-limit hits). It never stores
 *   passwords, tokens or raw IP addresses: the client is a truncated keyed
 *   hash and an unknown email is stored only as a hash. It has no foreign key
 *   so the record of an account deletion survives the deletion itself.
 *   Like the other account tables it is unreachable from user requests (no
 *   grant to the app role); administrators read it through the API.
 */
export const migration: Migration = {
  id: '0020_security_hardening',
  sql: /* sql */ `
ALTER TABLE sessions ADD COLUMN id BIGINT GENERATED ALWAYS AS IDENTITY;
ALTER TABLE sessions ADD CONSTRAINT uq_sessions_id UNIQUE (id);
ALTER TABLE sessions ADD COLUMN device TEXT CHECK (length(device) <= 120);
ALTER TABLE sessions ADD COLUMN location TEXT CHECK (length(location) <= 120);

ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ;

CREATE TABLE email_verifications (
  token_hash TEXT        PRIMARY KEY,
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email      TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);
CREATE INDEX idx_email_verifications_user ON email_verifications (user_id);

CREATE TABLE security_events (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER,
  kind         TEXT        NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  subject_hash TEXT        CHECK (length(subject_hash) <= 64),
  client_hash  TEXT        CHECK (length(client_hash) <= 64),
  detail       JSONB       NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_security_events_created ON security_events (created_at DESC, id DESC);
CREATE INDEX idx_security_events_user ON security_events (user_id, created_at DESC);
CREATE INDEX idx_security_events_kind ON security_events (kind, created_at DESC);
`,
};
