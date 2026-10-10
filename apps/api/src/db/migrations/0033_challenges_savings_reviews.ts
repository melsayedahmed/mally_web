import type { Migration } from './types';

/** [action, xp, category, scope] — starting values; tune them in xp_rules. */
const RULES: [string, number, 'challenges' | 'achievements', 'period' | 'once'][] = [
  // Daily (rotating)
  ['challenge_daily_expense', 10, 'challenges', 'period'],
  ['challenge_daily_obligations', 10, 'challenges', 'period'],
  // Weekly (rotating)
  ['challenge_weekly_recurring_review', 40, 'challenges', 'period'],
  ['challenge_weekly_spending_review', 40, 'challenges', 'period'],
  ['challenge_weekly_saving', 60, 'challenges', 'period'],
  // Monthly
  ['challenge_monthly_review', 150, 'challenges', 'period'],
  ['challenge_planner_pro', 75, 'challenges', 'period'],
  ['challenge_debt_review', 50, 'challenges', 'period'],
  ['challenge_budget_guardian', 200, 'challenges', 'period'],
  ['challenge_monthly_saver', 200, 'challenges', 'period'],
  // Long-term (period key 'once')
  ['challenge_first_week', 100, 'challenges', 'period'],
  ['challenge_setup_payday', 100, 'challenges', 'period'],
  ['challenge_first_savings', 50, 'challenges', 'period'],
  ['challenge_savings_consistency', 150, 'challenges', 'period'],
  ['challenge_emergency_25', 75, 'challenges', 'period'],
  ['challenge_emergency_50', 100, 'challenges', 'period'],
  ['challenge_emergency_75', 150, 'challenges', 'period'],
  ['challenge_first_repayment', 100, 'challenges', 'period'],
  // Achievements
  ['achievement_savings_beginner', 50, 'achievements', 'once'],
  ['achievement_budget_master', 300, 'achievements', 'once'],
  ['achievement_debt_fighter', 250, 'achievements', 'once'],
  ['achievement_financial_reviewer', 200, 'achievements', 'once'],
  ['achievement_journey_explorer', 150, 'achievements', 'once'],
];

/**
 * Challenges & achievements: savings, budgeting, debt, planning and review
 * challenges on top of the existing gamification (0018). Nothing existing is
 * reset: XP, levels, streaks, leagues, completed challenges and unlocked
 * achievements stay as they are; rewards still go only through award_xp()
 * (one ledger row per unique dedupe key) and progress only through
 * save_challenge_progress() / unlock_achievement().
 *
 * - wallets.is_savings: the user marks the wallets that hold savings.
 *   "Saving" is then money added to those wallets (income received there,
 *   transfers in from other wallets) net of what left them (transfers out to
 *   other wallets, expenses); moving money between two savings wallets is
 *   not new saving. False for every existing wallet.
 * - savings_monthly_targets: the user's monthly savings target, per month it
 *   applies from (a change made once a target is in force applies from the
 *   next month, so a month's target can't be lowered to win it).
 * - savings_goals: the emergency fund target and when it was set (only
 *   savings added after that count toward it).
 * - financial_reviews: months whose monthly review the user completed.
 * - New xp_rules for the new challenges and achievements; the goal_crusher
 *   achievement (kept disabled until now) is enabled: it is reached by
 *   completing the emergency fund.
 *
 * All three tables are user data: Row Level Security, user_id defaults to
 * the request's user, rows deleted with the user.
 */
export const migration: Migration = {
  id: '0033_challenges_savings_reviews',
  sql: /* sql */ `
ALTER TABLE wallets ADD COLUMN is_savings BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE savings_monthly_targets (
  user_id    INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  period     CHAR(7)       NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  -- NULL: no target from this month on.
  amount     NUMERIC(14,2) CHECK (amount IS NULL OR amount >= 100),
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period)
);

CREATE TABLE savings_goals (
  user_id               INTEGER       PRIMARY KEY DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  emergency_fund_target NUMERIC(14,2) CHECK (emergency_fund_target IS NULL OR emergency_fund_target >= 1000),
  emergency_started_at  TIMESTAMPTZ,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_savings_goals_emergency CHECK ((emergency_fund_target IS NULL) = (emergency_started_at IS NULL))
);

CREATE TABLE financial_reviews (
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  period      CHAR(7)     NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period)
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['savings_monthly_targets', 'savings_goals', 'financial_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON savings_monthly_targets, savings_goals TO pfm_app;
-- A completed review is a record of what happened: added once, never changed.
GRANT SELECT, INSERT ON financial_reviews TO pfm_app;
CREATE TRIGGER trg_savings_monthly_targets_updated_at BEFORE UPDATE ON savings_monthly_targets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_savings_goals_updated_at BEFORE UPDATE ON savings_goals FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO xp_rules (action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled) VALUES
${RULES.map(([a, xp, cat, scope]) => `  ('${a}', ${xp}, '${cat}', '${scope}', NULL, NULL, NULL, true)`).join(',\n')}
ON CONFLICT (action) DO NOTHING;
UPDATE xp_rules SET enabled = true WHERE action = 'achievement_goal_crusher';
`,
};
