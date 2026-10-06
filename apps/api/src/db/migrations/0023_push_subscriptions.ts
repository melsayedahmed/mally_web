import type { Migration } from './types';

/**
 * Web push readiness (no existing data is changed).
 *
 * push_subscriptions: the browsers / installed apps where an account turned
 * on device notifications. Isolated by Row Level Security like other user
 * data; the endpoint is unique per account, so the same device registering
 * again updates its row. last_notified_at lets the daily job push only when
 * there is something new; endpoints that the push service reports as gone
 * (404 / 410) are deleted, and an account's subscriptions go with it.
 * Pushes carry no payload: the device fetches the notification text from the
 * API with its own session, so nothing financial passes through a push
 * service.
 */
export const migration: Migration = {
  id: '0023_push_subscriptions',
  sql: /* sql */ `
CREATE TABLE push_subscriptions (
  id               INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  endpoint         TEXT        NOT NULL CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh           TEXT        NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
  auth             TEXT        NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{16,30}$'),
  device           TEXT        CHECK (length(device) <= 100),
  failures         INTEGER     NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_notified_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_push_subscriptions_user_endpoint UNIQUE (user_id, endpoint)
);
CREATE INDEX idx_push_subscriptions_user ON push_subscriptions (user_id);
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON push_subscriptions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON push_subscriptions TO pfm_app;
GRANT UPDATE (p256dh, auth, device) ON push_subscriptions TO pfm_app;
`,
};
