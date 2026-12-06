import type { Migration } from './types';

/**
 * App notifications on the phone (no existing data is changed).
 *
 * mobile_push_devices: the phones where the Mally app is signed in and may
 * show notifications, by their Firebase Cloud Messaging token. Isolated by
 * Row Level Security like push_subscriptions (0023). A token belongs to one
 * account at a time (signing in to another account on the same phone moves
 * it: the API removes the old row first). last_notified_at lets the server
 * wake a phone only when there is something new; tokens Firebase reports as
 * gone are deleted, and an account's phones go with it. A wake carries no
 * text: the app fetches the notification from the API with its own session.
 */
export const migration: Migration = {
  id: '0130_mobile_push_devices',
  sql: /* sql */ `
CREATE TABLE mobile_push_devices (
  id               INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  token            TEXT        NOT NULL CHECK (token ~ '^[A-Za-z0-9_:.-]+$' AND length(token) BETWEEN 20 AND 4096),
  platform         TEXT        NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios')),
  device           TEXT        CHECK (length(device) <= 100),
  failures         INTEGER     NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_notified_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_mobile_push_devices_token UNIQUE (token)
);
CREATE INDEX idx_mobile_push_devices_user ON mobile_push_devices (user_id);
ALTER TABLE mobile_push_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON mobile_push_devices USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON mobile_push_devices TO pfm_app;
GRANT UPDATE (platform, device) ON mobile_push_devices TO pfm_app;
`,
};
