import type { Migration } from './types';

/**
 * Referrals («ادعُ أصدقاءك»): codes, attribution, Pro rewards and the
 * referral leaderboard.
 *
 * - referral_profiles: each account's own referral code (random, unique) and
 *   whether it is hidden on the referral leaderboard. Every existing account
 *   gets a code here (an insert into this new table only: no existing row,
 *   balance, plan or payment is touched); new accounts get one at sign-up.
 * - referrals: who referred whom — set once, by the server, when the account
 *   is created with a valid code (one row per referred account: a unique
 *   key). qualified_at = the referred account confirmed its email (the
 *   moment it counts as a successful registration); paid_at = its first
 *   approved paid payment request (amount > 0). A deleted referred account
 *   keeps the row (referred_id becomes null), so counts never shrink.
 * - referral_rewards: the reward ledger — one row per milestone reached
 *   (every 5 successful registrations; every 2 paid subscribers), each with
 *   the Pro period it granted. Unique per (account, milestone, number), so a
 *   retry or a race can never grant the same reward twice.
 * - user_plans: 'referral' joins the sources of Pro time (a reward is Pro
 *   time like any other, never a payment), and (user_id, id) becomes a key
 *   the ledger points to (same-account rule).
 *
 * Additive: nothing existing changes except the new allowed source.
 */
export const migration: Migration = {
  id: '0085_referrals',
  sql: /* sql */ `
ALTER TABLE user_plans
  DROP CONSTRAINT user_plans_source_check,
  ADD CONSTRAINT user_plans_source_check CHECK (source IN ('payment', 'trial', 'admin', 'referral')),
  ADD CONSTRAINT user_plans_user_id_id_key UNIQUE (user_id, id);

CREATE TABLE referral_profiles (
  user_id            INTEGER     PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  code               TEXT        NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{8,12}$'),
  leaderboard_hidden BOOLEAN     NOT NULL DEFAULT false,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE referral_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON referral_profiles USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- A code for every existing account (random: gen_random_uuid). Running it again adds none.
INSERT INTO referral_profiles (user_id, code)
SELECT id, upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)) FROM users
ON CONFLICT (user_id) DO NOTHING;

CREATE TABLE referrals (
  id                 INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  referrer_id        INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  referred_id        INTEGER     UNIQUE REFERENCES users (id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  qualified_at       TIMESTAMPTZ,
  paid_at            TIMESTAMPTZ,
  payment_request_id INTEGER     REFERENCES payment_requests (id) ON DELETE SET NULL,
  CHECK (referrer_id <> referred_id),
  CHECK (paid_at IS NOT NULL OR payment_request_id IS NULL)
);
CREATE INDEX idx_referrals_referrer ON referrals (referrer_id, qualified_at);

CREATE TABLE referral_rewards (
  id               INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  milestone        TEXT        NOT NULL CHECK (milestone IN ('registrations', 'paid')),
  milestone_number INTEGER     NOT NULL CHECK (milestone_number > 0),
  -- The referrals counted when it was reached: 5, 10, … or 2, 4, …
  threshold        INTEGER     NOT NULL CHECK (threshold > 0),
  months           INTEGER     NOT NULL DEFAULT 1 CHECK (months = 1),
  user_plan_id     INTEGER     NOT NULL UNIQUE,
  granted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, milestone, milestone_number),
  FOREIGN KEY (user_id, user_plan_id) REFERENCES user_plans (user_id, id)
);
ALTER TABLE referral_rewards ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON referral_rewards USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
`,
};
