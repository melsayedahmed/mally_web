import type { Migration } from './types';

/** [rule, kind, points] — starting values; change them in stock_point_rules. */
const RULES: [string, 'task' | 'challenge' | 'achievement', number][] = [
  ['t_record_buy', 'task', 10],
  ['t_record_sell', 'task', 10],
  ['t_review_holdings', 'task', 5],
  ['t_review_pl', 'task', 10],
  ['t_review_allocation', 'task', 5],
  ['t_set_targets', 'task', 10],
  ['t_rebalance_analysis', 'task', 15],
  ['t_benchmark', 'task', 15],
  ['t_price_chart', 'task', 5],
  ['t_performance_review', 'task', 10],
  ['t_risk_review', 'task', 15],
  ['t_volatility_review', 'task', 10],
  ['t_what_if', 'task', 10],
  ['t_journal_entry', 'task', 10],
  ['t_decision_review', 'task', 10],
  ['t_record_dividend', 'task', 10],
  ['t_dividend_history', 'task', 5],
  ['t_reinvestment_sim', 'task', 10],
  ['t_indices', 'task', 5],
  ['t_news', 'task', 5],
  ['t_corporate_action', 'task', 5],
  ['t_price_alert', 'task', 10],
  ['t_manual_price', 'task', 5],
  ['t_investment_goal', 'task', 10],
  ['c_analysis_explorer', 'challenge', 30],
  ['c_three_stocks', 'challenge', 20],
  ['c_journal_three', 'challenge', 30],
  ['c_dividend_cycle', 'challenge', 20],
  ['c_simulations', 'challenge', 25],
  ['c_allocation_plan', 'challenge', 20],
  ['c_all_tools', 'challenge', 50],
  ['c_record_keeping', 'challenge', 40],
  ['c_weekly_review', 'challenge', 25],
  ['c_monthly_review', 'challenge', 50],
  ['a_first_trade', 'achievement', 20],
  ['a_first_journal', 'achievement', 15],
  ['a_first_dividend', 'achievement', 15],
  ['a_first_analysis', 'achievement', 15],
  ['a_first_benchmark', 'achievement', 20],
  ['a_first_risk', 'achievement', 15],
  ['a_first_simulation', 'achievement', 15],
  ['a_first_rebalance', 'achievement', 15],
  ['a_activities_5', 'achievement', 20],
  ['a_activities_10', 'achievement', 40],
  ['a_activities_20', 'achievement', 80],
  ['a_review_streak_4', 'achievement', 60],
  ['a_monthly_regular', 'achievement', 80],
  ['a_learning_path', 'achievement', 100],
];

/** Interactions the API may record (fixed here: a migration never changes after it ships). */
const INTERACTIONS = [
  'holdings_review',
  'pl_review',
  'allocation_review',
  'performance_review',
  'risk_review',
  'volatility_review',
  'benchmark_compare',
  'rebalance_review',
  'price_chart',
  'dividend_history',
  'reinvestment_sim',
  'indices_review',
  'news_review',
  'corporate_action_review',
];

/**
 * Stock-market tasks, challenges and achievements (additive only).
 *
 * - stock_point_rules: the points of every task / challenge / achievement
 *   (configuration, one place; the app role can read it).
 * - stock_rewards_settings: one row; launched_at = when this migration ran,
 *   which tells "recognised from history" apart from new activity.
 * - stock_interactions: analyses the API served with real data, once per
 *   user, kind, reference and day (no values, only ids). Written only by
 *   record_stock_interaction() for app_user_id().
 * - stock_points_ledger: every award — rule, award key (unique per user:
 *   the task / achievement id, or the challenge id and its window), points
 *   copied from the rule, when the activity happened (occurred_at, and how
 *   that date is known) and when it was awarded. Written only by
 *   award_stock_points(), which takes a rule name, never an amount.
 *
 * The app role can only read its own rows (Row Level Security); it has no
 * INSERT / UPDATE / DELETE on the ledger or the interactions. Points are a
 * separate ledger: nothing here touches money, wallets, holdings or XP.
 */
export const migration: Migration = {
  id: '0048_stock_rewards',
  sql: /* sql */ `
CREATE TABLE stock_point_rules (
  rule       TEXT        PRIMARY KEY CHECK (rule ~ '^[atc]_[a-z0-9_]{1,50}$'),
  kind       TEXT        NOT NULL CHECK (kind IN ('task', 'challenge', 'achievement')),
  points     INTEGER     NOT NULL CHECK (points > 0 AND points <= 1000),
  enabled    BOOLEAN     NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO stock_point_rules (rule, kind, points) VALUES
${RULES.map(([r, k, p]) => `  ('${r}', '${k}', ${p})`).join(',\n')};
CREATE TRIGGER trg_stock_point_rules_updated_at BEFORE UPDATE ON stock_point_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE stock_rewards_settings (
  id          BOOLEAN     PRIMARY KEY DEFAULT true CHECK (id),
  launched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO stock_rewards_settings DEFAULT VALUES;
GRANT SELECT ON stock_point_rules, stock_rewards_settings TO pfm_app;

CREATE TABLE stock_interactions (
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT        NOT NULL CHECK (kind IN (${INTERACTIONS.map((k) => `'${k}'`).join(', ')})),
  ref        TEXT        NOT NULL DEFAULT '' CHECK (ref ~ '^[a-z0-9:_-]{0,40}$'),
  day        DATE        NOT NULL DEFAULT current_date,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, ref, day)
);
CREATE INDEX idx_stock_interactions_user_created ON stock_interactions (user_id, created_at);

CREATE TABLE stock_points_ledger (
  id          BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rule        TEXT        NOT NULL REFERENCES stock_point_rules (rule),
  award_key   TEXT        NOT NULL CHECK (length(award_key) <= 80),
  points      INTEGER     NOT NULL CHECK (points > 0),
  occurred_at TIMESTAMPTZ NOT NULL,
  date_basis  TEXT        NOT NULL CHECK (date_basis IN ('record', 'record_updated', 'interaction', 'period')),
  awarded_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  detail      JSONB       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  CONSTRAINT uq_stock_points_award UNIQUE (user_id, award_key),
  CONSTRAINT chk_stock_points_key CHECK (award_key = rule OR award_key LIKE rule || ':%'),
  CONSTRAINT chk_stock_points_dates CHECK (occurred_at <= awarded_at + interval '5 minutes')
);
CREATE INDEX idx_stock_points_user ON stock_points_ledger (user_id, id DESC);

ALTER TABLE stock_interactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_points_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_interactions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE POLICY tenant_isolation ON stock_points_ledger USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT ON stock_interactions, stock_points_ledger TO pfm_app;

/* Record that the API served an analysis to the current user (once per kind, reference and day). */
CREATE FUNCTION record_stock_interaction(p_kind TEXT, p_ref TEXT DEFAULT '') RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := app_user_id(); ins INTEGER;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'stock rewards: no user in scope' USING ERRCODE = '42501'; END IF;
  INSERT INTO stock_interactions (user_id, kind, ref) VALUES (uid, p_kind, coalesce(p_ref, '')) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;

/*
 * Award one rule to the current user. The points come from stock_point_rules
 * (never from the caller); the award key makes it once per task, achievement
 * or challenge window. Returns the points awarded (0 when the rule is
 * disabled or the award exists). The condition itself is verified by the API
 * from the user's own records before calling.
 */
CREATE FUNCTION award_stock_points(p_rule TEXT, p_award_key TEXT, p_occurred_at TIMESTAMPTZ, p_date_basis TEXT, p_detail JSONB DEFAULT '{}')
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := app_user_id(); r stock_point_rules; newid BIGINT;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'stock rewards: no user in scope' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM stock_point_rules WHERE rule = p_rule AND enabled;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- One award decision at a time per user (concurrent evaluations stay exact).
  PERFORM pg_advisory_xact_lock(4712, uid);
  INSERT INTO stock_points_ledger (user_id, rule, award_key, points, occurred_at, date_basis, detail)
  VALUES (uid, p_rule, p_award_key, r.points, least(p_occurred_at, now()), p_date_basis, coalesce(p_detail, '{}'))
  ON CONFLICT (user_id, award_key) DO NOTHING
  RETURNING id INTO newid;
  RETURN CASE WHEN newid IS NULL THEN 0 ELSE r.points END;
END
$$;
REVOKE ALL ON FUNCTION record_stock_interaction(TEXT, TEXT), award_stock_points(TEXT, TEXT, TIMESTAMPTZ, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_stock_interaction(TEXT, TEXT), award_stock_points(TEXT, TEXT, TIMESTAMPTZ, TEXT, JSONB) TO pfm_app;
`,
};
