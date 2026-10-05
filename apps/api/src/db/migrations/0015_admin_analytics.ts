import type { Migration } from './types';

/**
 * Platform administration and analytics.
 *
 * - users.role ('user' | 'admin'): new accounts are always 'user'. No API
 *   endpoint can change a role; the original owner account becomes the first
 *   admin here. The API reads the role from this table on every request.
 * - users.status ('active' | 'suspended'), last_login_at, last_active_at.
 * - users.plan + subscriptions: ready for Free / Trial / Pro / Premium,
 *   renewal dates, MRR/ARR and churn. No payment processing.
 * - activity_events: what happened (feature + action), never amounts or
 *   other financial values. Written by the API inside the user's own
 *   request (Row Level Security: insert-only for the app role, own rows).
 *   Page views are kept once per user, feature and day.
 * - platform_wealth_snapshots: one row per day of the platform's aggregate
 *   tracked wealth. Gold values depend on prices that are not kept
 *   historically, so past days cannot be reconstructed honestly; history
 *   starts with the first snapshot.
 */
export const migration: Migration = {
  id: '0015_admin_analytics',
  sql: /* sql */ `
-- ------------------------------------------------------------------ roles, status, activity

ALTER TABLE users
  ADD COLUMN role           TEXT        NOT NULL DEFAULT 'user'   CHECK (role IN ('user', 'admin')),
  ADD COLUMN status         TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  ADD COLUMN plan           TEXT        NOT NULL DEFAULT 'free'   CHECK (plan IN ('free', 'trial', 'pro', 'premium')),
  ADD COLUMN last_login_at  TIMESTAMPTZ,
  ADD COLUMN last_active_at TIMESTAMPTZ;

-- The account that owns the data from before accounts existed is the first administrator.
UPDATE users SET role = 'admin' WHERE is_legacy_owner;
UPDATE users u SET last_active_at = s.last_seen
  FROM (SELECT user_id, max(last_seen_at) AS last_seen FROM sessions GROUP BY user_id) s
 WHERE s.user_id = u.id;

CREATE INDEX idx_users_created ON users (created_at);
CREATE INDEX idx_users_last_active ON users (last_active_at);
CREATE INDEX idx_users_role_status ON users (role, status);

-- ------------------------------------------------------------------ subscriptions (future billing)

CREATE TABLE subscriptions (
  id                 INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  plan               TEXT          NOT NULL CHECK (plan IN ('trial', 'pro', 'premium')),
  status             TEXT          NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'expired')),
  billing_interval   TEXT          CHECK (billing_interval IN ('month', 'year')),
  amount             NUMERIC(14,2) CHECK (amount >= 0),
  currency           CHAR(3)       NOT NULL DEFAULT 'EGP',
  started_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  current_period_end TIMESTAMPTZ,
  canceled_at        TIMESTAMPTZ,
  ended_at           TIMESTAMPTZ,
  provider           TEXT,
  provider_reference TEXT,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_subscriptions_user ON subscriptions (user_id);
CREATE INDEX idx_subscriptions_status ON subscriptions (status, current_period_end);
CREATE TRIGGER trg_subscriptions_updated_at BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- Owned by a user, but managed only by the platform: RLS on, nothing granted to the app role.
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON subscriptions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());

-- ------------------------------------------------------------------ activity events (no financial values)

CREATE TABLE activity_events (
  id         BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT        NOT NULL CHECK (kind IN ('account_created', 'login', 'password_changed', 'password_reset',
                                                   'profile_updated', 'created', 'updated', 'deleted', 'viewed', 'exported')),
  feature    TEXT        CHECK (feature ~ '^[a-z_]{1,40}$'),
  day        DATE        NOT NULL DEFAULT current_date,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_activity_events_created ON activity_events (created_at DESC, id DESC);
CREATE INDEX idx_activity_events_user ON activity_events (user_id, created_at DESC);
CREATE INDEX idx_activity_events_feature ON activity_events (feature, kind, user_id);
CREATE UNIQUE INDEX uq_activity_events_daily_view ON activity_events (user_id, kind, feature, day) WHERE kind = 'viewed';
ALTER TABLE activity_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON activity_events USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- Users' requests may only add their own events; they can't read the log.
GRANT INSERT ON activity_events TO pfm_app;
GRANT USAGE ON SEQUENCE activity_events_id_seq TO pfm_app;

-- ------------------------------------------------------------------ daily platform wealth (going forward)

CREATE TABLE platform_wealth_snapshots (
  day          DATE          PRIMARY KEY,
  cash         NUMERIC(20,2) NOT NULL,
  bank         NUMERIC(20,2) NOT NULL,
  wallets      NUMERIC(20,2) NOT NULL,
  gold         NUMERIC(20,2) NOT NULL,
  certificates NUMERIC(20,2) NOT NULL,
  total        NUMERIC(20,2) NOT NULL,
  users        INTEGER       NOT NULL,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_platform_wealth_snapshots_updated_at BEFORE UPDATE ON platform_wealth_snapshots
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Platform totals scan whole tables by date/type: support them.
CREATE INDEX idx_gold_transactions_match ON gold_transactions (user_id, karat, weight_grams) WHERE type = 'buy';
CREATE INDEX idx_bank_certificates_held ON bank_certificates (user_id) WHERE redeemed_date IS NULL;
`,
};
