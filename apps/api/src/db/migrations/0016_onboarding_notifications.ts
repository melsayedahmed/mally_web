import type { Migration } from './types';

/**
 * Onboarding and notifications.
 *
 * Onboarding (on the account, users table): profile fields, the step the
 * wizard is on, the choices made so far (onboarding_data) and when it was
 * completed. Every account that exists before this migration has already
 * been using the app, so it is marked completed and never sees the wizard.
 *
 * Notifications (per user, Row Level Security like all user data):
 * - notifications: category + type, title, message, optional action URL and
 *   metadata, read state. dedupe_key makes each event happen once per user
 *   (e.g. "cert:12:maturity:7:2028-11-12"): repeated job runs, refreshes or
 *   several servers can't create duplicates (unique index + ON CONFLICT).
 *   Users may read, mark read (read_at only) and delete their own rows;
 *   notifications are created by the server.
 * - notification_preferences: in-app categories, plus email / push choices
 *   stored for when those channels are connected. Security notices are
 *   always delivered in-app.
 * - announcements: platform messages written by administrators and fanned
 *   out to accounts as category "system" notifications.
 */
export const migration: Migration = {
  id: '0016_onboarding_notifications',
  sql: /* sql */ `
-- ------------------------------------------------------------------ onboarding (account)

ALTER TABLE users
  ADD COLUMN full_name               TEXT        CHECK (length(full_name) <= 100),
  ADD COLUMN display_name            TEXT        CHECK (length(display_name) <= 40),
  ADD COLUMN country                 CHAR(2)     NOT NULL DEFAULT 'EG' CHECK (country ~ '^[A-Z]{2}$'),
  ADD COLUMN onboarding_step         SMALLINT    NOT NULL DEFAULT 1 CHECK (onboarding_step BETWEEN 1 AND 6),
  ADD COLUMN onboarding_data         JSONB       NOT NULL DEFAULT '{}',
  ADD COLUMN onboarding_completed_at TIMESTAMPTZ;

-- Existing accounts already use the app: never send them through the wizard.
UPDATE users SET onboarding_completed_at = now(), onboarding_step = 6;

-- ------------------------------------------------------------------ notification preferences

CREATE TABLE notification_preferences (
  user_id             INTEGER     PRIMARY KEY DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  in_app_certificates BOOLEAN     NOT NULL DEFAULT true,
  in_app_financial    BOOLEAN     NOT NULL DEFAULT true,
  in_app_general      BOOLEAN     NOT NULL DEFAULT true,
  email_security      BOOLEAN     NOT NULL DEFAULT true,
  email_certificates  BOOLEAN     NOT NULL DEFAULT false,
  email_summaries     BOOLEAN     NOT NULL DEFAULT false,
  push_enabled        BOOLEAN     NOT NULL DEFAULT false,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_notification_preferences_updated_at BEFORE UPDATE ON notification_preferences
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_preferences USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON notification_preferences TO pfm_app;

-- ------------------------------------------------------------------ announcements (admin → everyone)

CREATE TABLE announcements (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind       TEXT        NOT NULL CHECK (kind IN ('announcement', 'maintenance', 'product_update')),
  title      TEXT        NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  message    TEXT        NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
  action_url TEXT        CHECK (action_url ~ '^/[^/]'),
  created_by INTEGER     REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------------ notifications

CREATE TABLE notifications (
  id              BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  category        TEXT        NOT NULL CHECK (category IN ('security', 'certificates', 'financial', 'system')),
  type            TEXT        NOT NULL CHECK (type ~ '^[a-z_]{1,40}$'),
  title           TEXT        NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  message         TEXT        NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
  action_url      TEXT        CHECK (action_url ~ '^/[^/]'),
  metadata        JSONB       NOT NULL DEFAULT '{}',
  dedupe_key      TEXT        CHECK (length(dedupe_key) <= 200),
  announcement_id INTEGER     REFERENCES announcements (id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at         TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_notifications_dedupe ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX idx_notifications_user_created ON notifications (user_id, created_at DESC, id DESC);
CREATE INDEX idx_notifications_user_unread ON notifications (user_id, id DESC) WHERE read_at IS NULL;
CREATE INDEX idx_notifications_user_category ON notifications (user_id, category, created_at DESC);
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- Users read, mark read and delete their own notifications; only the server creates them.
GRANT SELECT, DELETE ON notifications TO pfm_app;
GRANT UPDATE (read_at) ON notifications TO pfm_app;

-- Reminder scans read certificates/returns by date.
CREATE INDEX idx_bank_certificates_maturity ON bank_certificates (maturity_date) WHERE redeemed_date IS NULL;
CREATE INDEX idx_certificate_returns_due ON certificate_returns (due_date) WHERE status <> 'received';
`,
};
