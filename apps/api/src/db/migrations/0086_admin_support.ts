import type { Migration } from './types';

/**
 * User management & support («إدارة المستخدمين والدعم الفني»): the audit of
 * what administrators change in a user's records from the support tools.
 *
 * - admin_actions: one row per attempted support action — who acted, on which
 *   account and record, what, why (a mandatory reason), whether it succeeded
 *   or failed (and the error code), and a safe before/after summary (status,
 *   name — never an amount or balance). Append-only: a trigger refuses every
 *   UPDATE and DELETE, so no admin screen or query can rewrite or erase the
 *   history (TRUNCATE stays possible for the one-off database copy tool, which
 *   resets a whole target database). Ids are kept without foreign keys so the
 *   history stays when an account is later deleted.
 *
 * A platform table: no row-level security and no access for the app role
 * (user requests never see it); only admin routes read it.
 *
 * Additive: no existing table or row changes.
 */
export const migration: Migration = {
  id: '0086_admin_support',
  sql: /* sql */ `
CREATE TABLE admin_actions (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id        INTEGER     NOT NULL,
  target_user_id  INTEGER     NOT NULL,
  entity_type     TEXT        NOT NULL CHECK (entity_type IN ('wallet', 'credit_card')),
  entity_id       INTEGER     NOT NULL,
  action          TEXT        NOT NULL CHECK (action ~ '^[a-z_]+\\.[a-z_]+$'),
  reason          TEXT        NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 500),
  outcome         TEXT        NOT NULL CHECK (outcome IN ('succeeded', 'failed')),
  error_code      TEXT        CHECK (error_code IS NULL OR error_code ~ '^[A-Z_]{1,40}$'),
  summary         JSONB       NOT NULL DEFAULT '{}'::jsonb,
  request_id      TEXT        CHECK (request_id IS NULL OR char_length(request_id) <= 100),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((outcome = 'failed') = (error_code IS NOT NULL))
);
CREATE INDEX idx_admin_actions_target ON admin_actions (target_user_id, id DESC);

CREATE FUNCTION admin_actions_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_actions is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_admin_actions_no_change BEFORE UPDATE OR DELETE ON admin_actions FOR EACH ROW EXECUTE FUNCTION admin_actions_append_only();
`,
};
