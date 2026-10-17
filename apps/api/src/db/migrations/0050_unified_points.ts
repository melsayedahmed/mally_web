import type { Migration } from './types';

/**
 * One points system: the stock market's tasks, challenges and achievements
 * award points in the app's global ledger (xp_transactions), with the same
 * levels, history and per-user lock as every other reward.
 *
 * - Rules: every stock rule becomes a global rule `stock_<rule>` in xp_rules
 *   (same points and enabled state; category investing / challenges /
 *   achievements). xp_rules is the one place points are configured.
 * - History, reconciled once: no global rule ever covered a stock activity
 *   (the global "investing" rules are gold and certificates), so no activity
 *   was counted in both systems. Each stock award is copied into
 *   xp_transactions under the dedupe key `stock:<award key>` (unique per user:
 *   copying again adds nothing), with its own date (awarded_at → day,
 *   created_at), when the activity happened (occurredAt) and its source row
 *   (ledgerId) in metadata; the copied points are added to the profile total
 *   exactly once (only rows actually inserted). Monthly leagues are not
 *   rewritten: those points were awarded outside the leagues. The run's
 *   counts are recorded in job_runs (job points_unification).
 * - award_stock_points() now writes the global ledger (same lock as
 *   award_xp, points from xp_rules, never from the caller); a reward for an
 *   activity from before the stock rewards launched counts toward the total
 *   and level but not toward the current month's league.
 * - stock_points_awards: the stock part of the global ledger, for the stock
 *   page (a view; Row Level Security of xp_transactions applies).
 * - stock_points_ledger and stock_point_rules are kept unchanged as the
 *   record of the previous system; nothing reads or writes them any more.
 */
export const migration: Migration = {
  id: '0050_unified_points',
  sql: /* sql */ `
INSERT INTO xp_rules (action, xp, category, scope, cap_group, enabled)
SELECT 'stock_' || rule, points,
       CASE kind WHEN 'task' THEN 'investing' WHEN 'challenge' THEN 'challenges' ELSE 'achievements' END,
       CASE WHEN rule IN ('c_weekly_review', 'c_monthly_review') THEN 'period' ELSE 'once' END,
       'stock_' || rule, enabled
  FROM stock_point_rules
ON CONFLICT (action) DO NOTHING;

INSERT INTO gamification_profiles (user_id) SELECT DISTINCT user_id FROM stock_points_ledger ON CONFLICT (user_id) DO NOTHING;

CREATE TEMP TABLE points_moved ON COMMIT DROP AS
WITH moved AS (
  INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, reference_type, dedupe_key, day, period, metadata, created_at)
  SELECT l.user_id, x.action, x.category, x.cap_group, l.points, 'stock_reward', 'stock:' || l.award_key,
         l.awarded_at::date, to_char(l.awarded_at, 'YYYY-MM'),
         jsonb_build_object('source', 'stock_points_ledger', 'ledgerId', l.id, 'awardKey', l.award_key, 'occurredAt', l.occurred_at,
                            'dateBasis', l.date_basis, 'historical', l.occurred_at < s.launched_at, 'detail', l.detail, 'league', false),
         l.awarded_at
    FROM stock_points_ledger l
    JOIN xp_rules x ON x.action = 'stock_' || l.rule
   CROSS JOIN stock_rewards_settings s
  ORDER BY l.id
  ON CONFLICT (user_id, dedupe_key) DO NOTHING
  RETURNING user_id, xp
)
SELECT user_id, count(*)::int AS rows, sum(xp)::int AS xp FROM moved GROUP BY user_id;

UPDATE gamification_profiles g SET total_xp = g.total_xp + m.xp FROM points_moved m WHERE g.user_id = m.user_id;

INSERT INTO job_runs (job, status, steps, finished_at)
SELECT 'points_unification', 'ok',
       jsonb_build_object(
         'rules', (SELECT count(*) FROM xp_rules WHERE action LIKE 'stock\\_%'),
         'legacyAwards', (SELECT count(*) FROM stock_points_ledger),
         'copiedAwards', coalesce((SELECT sum(rows) FROM points_moved), 0),
         'users', (SELECT count(*) FROM points_moved),
         'points', coalesce((SELECT sum(xp) FROM points_moved), 0),
         'overlap', 0),
       now();

CREATE OR REPLACE FUNCTION award_stock_points(p_rule TEXT, p_award_key TEXT, p_occurred_at TIMESTAMPTZ, p_date_basis TEXT, p_detail JSONB DEFAULT '{}')
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid      INTEGER := app_user_id();
  r        xp_rules;
  occurred TIMESTAMPTZ := least(p_occurred_at, now());
  live     BOOLEAN;
  newid    BIGINT;
  lg       TEXT;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'stock rewards: no user in scope' USING ERRCODE = '42501'; END IF;
  IF p_award_key IS NULL OR length(p_award_key) > 80 OR NOT (p_award_key = p_rule OR p_award_key LIKE p_rule || ':%') THEN
    RAISE EXCEPTION 'stock rewards: invalid award key' USING ERRCODE = '22023';
  END IF;
  IF p_date_basis NOT IN ('record', 'record_updated', 'interaction', 'period') THEN
    RAISE EXCEPTION 'stock rewards: invalid date basis' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM xp_rules WHERE action = 'stock_' || p_rule AND enabled;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- The same per-user lock as award_xp(): one award decision at a time across the whole points system.
  PERFORM pg_advisory_xact_lock(4711, uid);
  live := occurred >= (SELECT launched_at FROM stock_rewards_settings);
  INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, reference_type, dedupe_key, metadata)
  VALUES (uid, r.action, r.category, coalesce(r.cap_group, r.action), r.xp, 'stock_reward', 'stock:' || p_award_key,
          jsonb_build_object('awardKey', p_award_key, 'occurredAt', occurred, 'dateBasis', p_date_basis, 'historical', NOT live, 'detail', coalesce(p_detail, '{}'), 'league', live))
  ON CONFLICT (user_id, dedupe_key) DO NOTHING
  RETURNING id INTO newid;
  IF newid IS NULL THEN RETURN 0; END IF;
  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  UPDATE gamification_profiles SET total_xp = total_xp + r.xp WHERE user_id = uid RETURNING league INTO lg;
  -- Recognition of history before the launch counts toward the level, not toward this month's league.
  IF live THEN
    INSERT INTO league_memberships (user_id, period, league, xp) VALUES (uid, to_char(current_date, 'YYYY-MM'), lg, r.xp)
    ON CONFLICT (user_id, period) DO UPDATE SET xp = league_memberships.xp + EXCLUDED.xp;
  END IF;
  RETURN r.xp;
END
$$;

CREATE VIEW stock_points_awards WITH (security_invoker = true) AS
SELECT id, user_id, substring(action FROM 7) AS rule, substring(dedupe_key FROM 7) AS award_key, xp AS points,
       coalesce((metadata->>'occurredAt')::timestamptz, created_at) AS occurred_at, created_at AS awarded_at,
       coalesce(metadata->>'dateBasis', 'record') AS date_basis
  FROM xp_transactions
 WHERE action LIKE 'stock\\_%';
GRANT SELECT ON stock_points_awards TO pfm_app;
`,
};
