import type { Migration } from './types';

/**
 * Free / Pro plans with manual payments (InstaPay, Vodafone Cash, Fawry).
 *
 * - billing_settings: one row, edited by administrators — Pro prices
 *   (monthly / annual, EGP), the one-time trial, an optional grace period,
 *   the Free plan's limits (null = no limit), the Pro feature list and each
 *   payment method's instructions, account details and optional fee.
 * - user_plans: every Pro period an account has had (paid, trial or granted
 *   by an administrator): its start and end, and the payment request it came
 *   from. An account is Pro while an active period covers now (plus the grace
 *   period for paid / granted ones); when it ends the account is Free again —
 *   nothing is deleted and nothing renews by itself. One period per payment
 *   request and one trial per account (unique indexes), so a retried approval
 *   or trial never adds time twice.
 * - payment_requests: what an account asked to pay, with the price and
 *   discount computed by the server, the payment method's fee as charged
 *   (amount and rule, fixed at submission), the payment proof (kept in the database,
 *   never at a public address) and the review outcome. One pending request per
 *   account; a retried submission (same request id) is the same request.
 * - coupons / coupon_redemptions: discount codes and who used them. A
 *   redemption is taken when a request is submitted (under a row lock, so the
 *   limits hold under concurrency) and released if the request is rejected or
 *   cancelled.
 * - usage_events: counted actions with a monthly / daily Free limit (exports).
 *
 * Additive: no existing table or row changes. Every account starts on Free.
 */
export const migration: Migration = {
  id: '0080_billing',
  sql: /* sql */ `
CREATE TABLE billing_settings (
  id                  BOOLEAN       PRIMARY KEY DEFAULT true CHECK (id),
  pro_monthly_price   NUMERIC(12,2) NOT NULL DEFAULT 99 CHECK (pro_monthly_price > 0),
  pro_annual_price    NUMERIC(12,2) NOT NULL DEFAULT 999 CHECK (pro_annual_price > 0),
  trial_enabled       BOOLEAN       NOT NULL DEFAULT true,
  trial_days          SMALLINT      NOT NULL DEFAULT 7 CHECK (trial_days BETWEEN 1 AND 90),
  grace_days          SMALLINT      NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 30),
  free_limits         JSONB         NOT NULL DEFAULT '{"wallets":5,"transactionsPerMonth":100,"activeBudgets":3,"associations":2,"creditCards":1,"metalRecords":5,"aiPerDay":5,"exportsPerMonth":3}',
  pro_features        JSONB         NOT NULL DEFAULT '[]',
  payment_methods     JSONB         NOT NULL DEFAULT '{"instapay":{"enabled":false,"account":"","instructions":""},"vodafone_cash":{"enabled":false,"account":"","instructions":""},"fawry":{"enabled":false,"account":"","instructions":""}}',
  updated_by          INTEGER       REFERENCES users (id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now()
);
INSERT INTO billing_settings DEFAULT VALUES;
GRANT SELECT ON billing_settings TO pfm_app;

CREATE TABLE coupons (
  id               INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code             TEXT          NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  kind             TEXT          NOT NULL CHECK (kind IN ('percent', 'fixed')),
  value            NUMERIC(12,2) NOT NULL CHECK (value > 0 AND (kind <> 'percent' OR value <= 100)),
  starts_at        TIMESTAMPTZ,
  ends_at          TIMESTAMPTZ,
  max_redemptions  INTEGER       CHECK (max_redemptions > 0),
  per_user_limit   INTEGER       NOT NULL DEFAULT 1 CHECK (per_user_limit > 0),
  periods          TEXT[]        NOT NULL DEFAULT '{monthly,annual}' CHECK (periods <@ '{monthly,annual}' AND cardinality(periods) > 0),
  min_amount       NUMERIC(12,2) CHECK (min_amount > 0),
  active           BOOLEAN       NOT NULL DEFAULT true,
  created_by       INTEGER       REFERENCES users (id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE TRIGGER trg_coupons_updated_at BEFORE UPDATE ON coupons FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payment_requests (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reference       TEXT          NOT NULL UNIQUE CHECK (reference ~ '^PRO-[A-Z0-9]{8}$'),
  billing_period  TEXT          NOT NULL CHECK (billing_period IN ('monthly', 'annual')),
  method          TEXT          NOT NULL CHECK (method IN ('instapay', 'vodafone_cash', 'fawry')),
  list_price      NUMERIC(12,2) NOT NULL CHECK (list_price > 0),
  discount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= list_price),
  -- The payment method's fee as charged (its rule kept with it), never recomputed after submission.
  fee_amount      NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  fee             JSONB,
  amount          NUMERIC(12,2) NOT NULL CHECK (amount = list_price - discount + fee_amount),
  coupon_id       INTEGER       REFERENCES coupons (id) ON DELETE SET NULL,
  payer_reference TEXT          CHECK (length(payer_reference) <= 80),
  proof           BYTEA,
  proof_type      TEXT          CHECK (proof_type IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  proof_size      INTEGER       CHECK (proof_size > 0),
  status          TEXT          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  rejection_reason TEXT         CHECK (length(btrim(rejection_reason)) BETWEEN 1 AND 500),
  reviewed_by     INTEGER       REFERENCES users (id) ON DELETE SET NULL,
  reviewed_at     TIMESTAMPTZ,
  request_id      UUID          NOT NULL,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CHECK ((proof IS NULL) = (proof_type IS NULL) AND (proof IS NULL) = (proof_size IS NULL)),
  CHECK (proof IS NOT NULL OR amount = 0),
  CHECK (fee IS NOT NULL OR fee_amount = 0),
  CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CHECK ((status IN ('approved', 'rejected')) = (reviewed_at IS NOT NULL)),
  UNIQUE (user_id, request_id),
  UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_payment_requests_pending ON payment_requests (user_id) WHERE status = 'pending';
CREATE INDEX idx_payment_requests_status ON payment_requests (status, created_at DESC);
CREATE TRIGGER trg_payment_requests_updated_at BEFORE UPDATE ON payment_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE payment_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_requests USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());

CREATE TABLE coupon_redemptions (
  id                 INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  coupon_id          INTEGER       NOT NULL REFERENCES coupons (id) ON DELETE CASCADE,
  user_id            INTEGER       NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  payment_request_id INTEGER       NOT NULL UNIQUE,
  amount_off         NUMERIC(12,2) NOT NULL CHECK (amount_off >= 0),
  released_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, payment_request_id) REFERENCES payment_requests (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_coupon_redemptions_coupon ON coupon_redemptions (coupon_id, user_id) WHERE released_at IS NULL;
ALTER TABLE coupon_redemptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON coupon_redemptions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());

CREATE TABLE user_plans (
  id                 INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  plan               TEXT        NOT NULL DEFAULT 'pro' CHECK (plan = 'pro'),
  source             TEXT        NOT NULL CHECK (source IN ('payment', 'trial', 'admin')),
  billing_period     TEXT        CHECK (billing_period IN ('monthly', 'annual')),
  starts_at          TIMESTAMPTZ NOT NULL,
  ends_at            TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  status             TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'revoked')),
  payment_request_id INTEGER     UNIQUE,
  note               TEXT        CHECK (length(note) <= 300),
  created_by         INTEGER     REFERENCES users (id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at           TIMESTAMPTZ,
  CHECK (source = 'payment' OR payment_request_id IS NULL),
  FOREIGN KEY (user_id, payment_request_id) REFERENCES payment_requests (user_id, id)
);
CREATE UNIQUE INDEX uq_user_plans_trial ON user_plans (user_id) WHERE source = 'trial';
CREATE INDEX idx_user_plans_user ON user_plans (user_id, ends_at DESC);
ALTER TABLE user_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_plans USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT ON user_plans TO pfm_app;

CREATE TABLE usage_events (
  id         BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT        NOT NULL CHECK (kind IN ('export')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_usage_events_user ON usage_events (user_id, kind, created_at DESC);
ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON usage_events USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON usage_events TO pfm_app;
GRANT USAGE, SELECT ON SEQUENCE usage_events_id_seq TO pfm_app;
`,
};
