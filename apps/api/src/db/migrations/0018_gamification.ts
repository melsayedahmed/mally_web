import type { Migration } from './types';

/** [action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled] — starting values; change them in xp_rules. */
type Rule = [string, number, string, string, string | null, number | null, number | null, boolean];

const RULES: Rule[] = [
  // Onboarding & visits
  ['onboarding_completed', 100, 'onboarding', 'once', null, null, null, true],
  ['daily_visit', 5, 'consistency', 'daily', null, 1, null, true],
  // Tracking: the first 20 records of a month earn XP (income, expenses and transfers share the cap)
  ['income_created', 10, 'tracking', 'per_ref', 'transactions', null, 20, true],
  ['expense_created', 5, 'tracking', 'per_ref', 'transactions', null, 20, true],
  ['transfer_created', 5, 'tracking', 'per_ref', 'transactions', null, 20, true],
  ['loan_created', 10, 'tracking', 'per_ref', 'settlements', null, 5, true],
  ['debt_created', 10, 'tracking', 'per_ref', 'settlements', null, 5, true],
  ['import_completed', 20, 'tracking', 'daily', null, 1, null, true],
  // Organizing
  ['wallet_created', 20, 'organizing', 'per_ref', 'wallets', null, 3, true],
  ['category_created', 5, 'organizing', 'per_ref', 'categories', null, 5, true],
  // Investing (records, never their value)
  ['gold_created', 25, 'investing', 'per_ref', 'investments', null, 5, true],
  ['certificate_created', 30, 'investing', 'per_ref', 'investments', null, 5, true],
  // Planning
  ['budget_set', 30, 'planning', 'monthly', null, null, null, true],
  ['income_plan_set', 30, 'planning', 'monthly', null, null, null, true],
  ['association_created', 15, 'planning', 'per_ref', 'associations', null, 3, true],
  ['goal_created', 30, 'planning', 'per_ref', 'goals', null, 5, false],
  ['goal_milestone', 100, 'planning', 'period', null, null, null, false],
  // Reports
  ['report_reviewed', 10, 'reports', 'weekly', null, null, null, true],
  ['data_exported', 10, 'reports', 'monthly', null, null, null, true],
  // Streak milestones (once per streak run; period = the day the streak started)
  ['streak_7', 50, 'consistency', 'period', null, null, null, true],
  ['streak_14', 100, 'consistency', 'period', null, null, null, true],
  ['streak_30', 300, 'consistency', 'period', null, null, null, true],
  ['streak_60', 600, 'consistency', 'period', null, null, null, true],
  ['streak_100', 1000, 'consistency', 'period', null, null, null, true],
  // Challenges (period = the challenge period)
  ['challenge_daily_log', 15, 'challenges', 'period', null, null, null, true],
  ['challenge_track_week', 150, 'challenges', 'period', null, null, null, true],
  ['challenge_budget_review', 40, 'challenges', 'period', null, null, null, true],
  ['challenge_consistent_month', 200, 'challenges', 'period', null, null, null, true],
  ['challenge_savings_discipline', 250, 'challenges', 'period', null, null, null, true],
  ['challenge_first_budget', 100, 'challenges', 'period', null, null, null, true],
  ['challenge_organize_assets', 200, 'challenges', 'period', null, null, null, true],
  ['challenge_plan_income', 75, 'challenges', 'period', null, null, null, true],
  // Achievements (once each)
  ['achievement_first_step', 20, 'achievements', 'once', null, null, null, true],
  ['achievement_money_tracker', 100, 'achievements', 'once', null, null, null, true],
  ['achievement_organized', 50, 'achievements', 'once', null, null, null, true],
  ['achievement_gold_collector', 30, 'achievements', 'once', null, null, null, true],
  ['achievement_investor', 50, 'achievements', 'once', null, null, null, true],
  ['achievement_on_a_roll', 50, 'achievements', 'once', null, null, null, true],
  ['achievement_consistent', 300, 'achievements', 'once', null, null, null, true],
  ['achievement_planner', 150, 'achievements', 'once', null, null, null, true],
  ['achievement_wealth_builder', 300, 'achievements', 'once', null, null, null, true],
  ['achievement_goal_setter', 100, 'achievements', 'once', null, null, null, true],
  ['achievement_challenger', 200, 'achievements', 'once', null, null, null, true],
  ['achievement_financial_master', 1000, 'achievements', 'once', null, null, null, true],
  ['achievement_goal_crusher', 150, 'achievements', 'once', null, null, null, false],
];

const sqlValue = (v: string | number | boolean | null) => (v === null ? 'NULL' : typeof v === 'string' ? `'${v}'` : String(v));

/**
 * Financial gamification: XP, levels, achievements, challenges, streaks,
 * monthly leagues and leaderboards.
 *
 * Integrity model
 * - Users (the restricted pfm_app role) can only READ their own gamification
 *   rows (Row Level Security) and change two preferences on their profile
 *   (leaderboard visibility, the last level-up they've seen). Every write
 *   that grants anything goes through SECURITY DEFINER functions that act
 *   only for app_user_id(): award_xp(), record_financial_activity(),
 *   save_challenge_progress(), unlock_achievement(), notify_progress().
 * - award_xp() takes an action name, never an amount: the XP, its scope
 *   (once / per record / daily / weekly / monthly / per period) and its caps
 *   come from xp_rules. Every award is a row in the xp_transactions ledger
 *   with a unique (user, dedupe_key), so refreshes, retries and concurrent
 *   requests can't award twice; a referenced record must exist and belong
 *   to the user; caps (e.g. 20 transactions a month) bound create/delete
 *   farming. Refused attempts are counted in xp_denials for abuse analytics.
 * - XP is earned for behaviour (tracking, planning, consistency), never for
 *   amounts of money.
 * - "Today" is the database session's date, which is the application
 *   timezone (Africa/Cairo) on every connection.
 *
 * Leaderboards come from leaderboard(), which returns only rank, a display
 * name allowed by the user's privacy choice, XP, total XP and league —
 * never any financial value. Hidden users are left out (except for
 * themselves).
 */
export const migration: Migration = {
  id: '0018_gamification',
  sql: /* sql */ `
-- ------------------------------------------------------------------ rules (configuration)

CREATE TABLE xp_rules (
  action      TEXT        PRIMARY KEY CHECK (action ~ '^[a-z0-9_]{1,60}$'),
  xp          INTEGER     NOT NULL CHECK (xp > 0 AND xp <= 10000),
  category    TEXT        NOT NULL CHECK (category IN ('onboarding', 'tracking', 'organizing', 'investing', 'planning', 'reports', 'consistency', 'challenges', 'achievements')),
  scope       TEXT        NOT NULL CHECK (scope IN ('once', 'per_ref', 'daily', 'weekly', 'monthly', 'period')),
  cap_group   TEXT,
  daily_cap   INTEGER     CHECK (daily_cap > 0),
  monthly_cap INTEGER     CHECK (monthly_cap > 0),
  enabled     BOOLEAN     NOT NULL DEFAULT true,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO xp_rules (action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled) VALUES
${RULES.map((r) => `  (${r.map(sqlValue).join(', ')})`).join(',\n')};
GRANT SELECT ON xp_rules TO pfm_app;

-- ------------------------------------------------------------------ per-user state

CREATE TABLE gamification_profiles (
  user_id                INTEGER     PRIMARY KEY DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  total_xp               INTEGER     NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  league                 TEXT        NOT NULL DEFAULT 'bronze' CHECK (league IN ('bronze', 'silver', 'gold', 'diamond')),
  streak_current         INTEGER     NOT NULL DEFAULT 0 CHECK (streak_current >= 0),
  streak_best            INTEGER     NOT NULL DEFAULT 0 CHECK (streak_best >= 0),
  streak_started         DATE,
  streak_last_day        DATE,
  level_seen             INTEGER     NOT NULL DEFAULT 1 CHECK (level_seen >= 1),
  leaderboard_visibility TEXT        NOT NULL DEFAULT 'anonymous' CHECK (leaderboard_visibility IN ('public', 'anonymous', 'hidden')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_gamification_profiles_updated_at BEFORE UPDATE ON gamification_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX idx_gamification_profiles_league ON gamification_profiles (league);

CREATE TABLE xp_transactions (
  id             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  action         TEXT        NOT NULL,
  category       TEXT        NOT NULL,
  cap_group      TEXT        NOT NULL,
  xp             INTEGER     NOT NULL CHECK (xp > 0),
  reference_type TEXT,
  reference_id   TEXT,
  dedupe_key     TEXT        NOT NULL CHECK (length(dedupe_key) <= 200),
  day            DATE        NOT NULL DEFAULT current_date,
  period         CHAR(7)     NOT NULL DEFAULT to_char(current_date, 'YYYY-MM'),
  metadata       JSONB       NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_xp_transactions_dedupe UNIQUE (user_id, dedupe_key)
);
CREATE INDEX idx_xp_transactions_user_created ON xp_transactions (user_id, created_at DESC, id DESC);
CREATE INDEX idx_xp_transactions_user_cap_day ON xp_transactions (user_id, cap_group, day);
CREATE INDEX idx_xp_transactions_day ON xp_transactions (day);

-- Refused awards (caps, duplicates, foreign references), counted per user/day/action/reason.
CREATE TABLE xp_denials (
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day        DATE        NOT NULL DEFAULT current_date,
  action     TEXT        NOT NULL,
  reason     TEXT        NOT NULL CHECK (reason IN ('daily_cap', 'monthly_cap', 'duplicate', 'reference', 'condition')),
  attempts   INTEGER     NOT NULL DEFAULT 1,
  last_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day, action, reason)
);
CREATE INDEX idx_xp_denials_day ON xp_denials (day);

-- Days with a meaningful financial action, per feature (streaks, challenges).
CREATE TABLE gamification_activity (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day     DATE    NOT NULL DEFAULT current_date,
  feature TEXT    NOT NULL CHECK (feature ~ '^[a-z_]{1,40}$'),
  PRIMARY KEY (user_id, day, feature)
);

CREATE TABLE user_achievements (
  user_id     INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  achievement TEXT        NOT NULL CHECK (achievement ~ '^[a-z0-9_]{1,60}$'),
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, achievement)
);
CREATE INDEX idx_user_achievements_achievement ON user_achievements (achievement);

CREATE TABLE user_challenges (
  user_id      INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  challenge    TEXT        NOT NULL CHECK (challenge ~ '^[a-z0-9_]{1,60}$'),
  period_key   TEXT        NOT NULL CHECK (length(period_key) <= 20),
  progress     INTEGER     NOT NULL DEFAULT 0 CHECK (progress >= 0),
  target       INTEGER     NOT NULL CHECK (target > 0),
  completed_at TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, challenge, period_key)
);
CREATE INDEX idx_user_challenges_period ON user_challenges (challenge, period_key);

-- Monthly leagues: one row per user and month in which they earned XP.
CREATE TABLE league_memberships (
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  period     CHAR(7) NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  league     TEXT    NOT NULL CHECK (league IN ('bronze', 'silver', 'gold', 'diamond')),
  xp         INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  final_rank INTEGER,
  outcome    TEXT    CHECK (outcome IN ('promoted', 'stayed', 'demoted')),
  PRIMARY KEY (user_id, period)
);
CREATE INDEX idx_league_memberships_period ON league_memberships (period, league, xp DESC);

-- Months whose league results are final (platform table, written by the daily job).
CREATE TABLE league_periods (
  period       CHAR(7)     PRIMARY KEY,
  finalized_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['gamification_profiles', 'xp_transactions', 'xp_denials', 'gamification_activity', 'user_achievements', 'user_challenges', 'league_memberships'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END
$$;
-- Users read their own rows; the only direct write is two profile preferences.
GRANT SELECT ON gamification_profiles, xp_transactions, gamification_activity, user_achievements, user_challenges, league_memberships TO pfm_app;
GRANT UPDATE (leaderboard_visibility, level_seen) ON gamification_profiles TO pfm_app;

-- ------------------------------------------------------------------ notifications: progress category

ALTER TABLE notifications DROP CONSTRAINT notifications_category_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_category_check CHECK (category IN ('security', 'certificates', 'financial', 'system', 'progress'));
ALTER TABLE notification_preferences ADD COLUMN in_app_progress BOOLEAN NOT NULL DEFAULT true;

-- ------------------------------------------------------------------ functions (act only for app_user_id())

CREATE FUNCTION gamification_require_user() RETURNS INTEGER
LANGUAGE plpgsql STABLE AS $$
DECLARE uid INTEGER := app_user_id();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'gamification: no user in scope' USING ERRCODE = '42501'; END IF;
  RETURN uid;
END
$$;

CREATE FUNCTION xp_deny(uid INTEGER, p_action TEXT, p_reason TEXT) RETURNS INTEGER
LANGUAGE sql AS $$
  INSERT INTO xp_denials (user_id, action, reason) VALUES (uid, p_action, p_reason)
  ON CONFLICT (user_id, day, action, reason) DO UPDATE SET attempts = xp_denials.attempts + 1, last_at = now();
  SELECT 0;
$$;

/* The profile, created on first use. */
CREATE FUNCTION gamification_profile() RETURNS SETOF gamification_profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := gamification_require_user();
BEGIN
  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  RETURN QUERY SELECT * FROM gamification_profiles WHERE user_id = uid;
END
$$;

/*
 * Award the XP of one action to the current user. Returns the XP awarded
 * (0 when the rule is disabled, the reward was already given, a cap is
 * reached, the referenced record isn't the user's, or a condition fails).
 */
CREATE FUNCTION award_xp(p_action TEXT, p_ref_type TEXT DEFAULT NULL, p_ref_id TEXT DEFAULT NULL, p_period TEXT DEFAULT NULL, p_metadata JSONB DEFAULT '{}')
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid   INTEGER := gamification_require_user();
  r     xp_rules;
  d     DATE := current_date;
  wk    DATE := current_date - ((extract(dow FROM current_date)::int + 1) % 7);
  grp   TEXT;
  k     TEXT;
  n     INTEGER;
  ok    BOOLEAN;
  newid BIGINT;
  lg    TEXT;
BEGIN
  SELECT * INTO r FROM xp_rules WHERE action = p_action AND enabled;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- One award decision at a time per user (caps and dedupe stay exact under concurrency).
  PERFORM pg_advisory_xact_lock(4711, uid);

  IF p_action = 'onboarding_completed' AND NOT EXISTS (SELECT 1 FROM users WHERE id = uid AND onboarding_completed_at IS NOT NULL) THEN
    RETURN xp_deny(uid, p_action, 'condition');
  END IF;
  IF r.scope = 'per_ref' THEN
    IF p_ref_type IS NULL OR p_ref_id IS NULL OR p_ref_id !~ '^[0-9]{1,10}$' THEN RETURN xp_deny(uid, p_action, 'reference'); END IF;
    IF p_ref_type NOT IN ('income_transactions', 'expense_transactions', 'wallet_transfers', 'gold_transactions', 'bank_certificates',
                          'wallets', 'expense_categories', 'income_sources', 'loans', 'debts', 'associations') THEN
      RETURN xp_deny(uid, p_action, 'reference');
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1 AND user_id = $2)', p_ref_type) INTO ok USING p_ref_id::int, uid;
    IF NOT ok THEN RETURN xp_deny(uid, p_action, 'reference'); END IF;
  END IF;
  IF r.scope = 'period' AND (p_period IS NULL OR length(p_period) > 20) THEN RETURN xp_deny(uid, p_action, 'condition'); END IF;

  k := CASE r.scope
         WHEN 'once' THEN p_action
         WHEN 'per_ref' THEN p_action || ':' || p_ref_type || ':' || p_ref_id
         WHEN 'daily' THEN p_action || ':' || d
         WHEN 'weekly' THEN p_action || ':' || wk
         WHEN 'monthly' THEN p_action || ':' || to_char(d, 'YYYY-MM')
         ELSE p_action || ':' || p_period
       END;
  IF EXISTS (SELECT 1 FROM xp_transactions WHERE user_id = uid AND dedupe_key = k) THEN
    -- Expected for daily/weekly/monthly/once rewards; a repeated record or period reward is a duplicate attempt.
    IF r.scope IN ('per_ref', 'period') THEN PERFORM xp_deny(uid, p_action, 'duplicate'); END IF;
    RETURN 0;
  END IF;

  grp := coalesce(r.cap_group, r.action);
  IF r.daily_cap IS NOT NULL THEN
    SELECT count(*) INTO n FROM xp_transactions WHERE user_id = uid AND cap_group = grp AND day = d;
    IF n >= r.daily_cap THEN RETURN xp_deny(uid, p_action, 'daily_cap'); END IF;
  END IF;
  IF r.monthly_cap IS NOT NULL THEN
    SELECT count(*) INTO n FROM xp_transactions WHERE user_id = uid AND cap_group = grp AND day >= date_trunc('month', d)::date;
    IF n >= r.monthly_cap THEN RETURN xp_deny(uid, p_action, 'monthly_cap'); END IF;
  END IF;

  INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, reference_type, reference_id, dedupe_key, metadata)
  VALUES (uid, p_action, r.category, grp, r.xp, p_ref_type, p_ref_id, k, coalesce(p_metadata, '{}'))
  ON CONFLICT (user_id, dedupe_key) DO NOTHING
  RETURNING id INTO newid;
  IF newid IS NULL THEN RETURN 0; END IF;

  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  UPDATE gamification_profiles SET total_xp = total_xp + r.xp WHERE user_id = uid RETURNING league INTO lg;
  INSERT INTO league_memberships (user_id, period, league, xp) VALUES (uid, to_char(d, 'YYYY-MM'), lg, r.xp)
  ON CONFLICT (user_id, period) DO UPDATE SET xp = league_memberships.xp + EXCLUDED.xp;
  RETURN r.xp;
END
$$;

/* A meaningful financial action today: records the feature and advances the streak (once per day). */
CREATE FUNCTION record_financial_activity(p_feature TEXT)
RETURNS TABLE (streak INTEGER, started DATE, advanced BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid INTEGER := gamification_require_user();
  d   DATE := current_date;
  p   gamification_profiles;
BEGIN
  INSERT INTO gamification_activity (user_id, day, feature) VALUES (uid, d, p_feature) ON CONFLICT DO NOTHING;
  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO p FROM gamification_profiles WHERE user_id = uid FOR UPDATE;
  IF p.streak_last_day = d THEN
    RETURN QUERY SELECT p.streak_current, p.streak_started, false;
    RETURN;
  END IF;
  IF p.streak_last_day = d - 1 THEN
    p.streak_current := p.streak_current + 1;
  ELSE
    p.streak_current := 1;
    p.streak_started := d;
  END IF;
  UPDATE gamification_profiles
     SET streak_current = p.streak_current, streak_started = p.streak_started, streak_last_day = d,
         streak_best = greatest(streak_best, p.streak_current)
   WHERE user_id = uid;
  RETURN QUERY SELECT p.streak_current, p.streak_started, true;
END
$$;

/* Store a challenge's progress (computed by the server from the user's records). Returns true when it just became complete. */
CREATE FUNCTION save_challenge_progress(p_challenge TEXT, p_period TEXT, p_progress INTEGER, p_target INTEGER) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid  INTEGER := gamification_require_user();
  done TIMESTAMPTZ;
BEGIN
  INSERT INTO user_challenges (user_id, challenge, period_key, progress, target, completed_at)
  VALUES (uid, p_challenge, p_period, greatest(p_progress, 0), p_target, CASE WHEN p_progress >= p_target THEN now() END)
  ON CONFLICT (user_id, challenge, period_key) DO UPDATE
     SET progress = CASE WHEN user_challenges.completed_at IS NULL THEN EXCLUDED.progress ELSE user_challenges.progress END,
         target = EXCLUDED.target,
         completed_at = coalesce(user_challenges.completed_at, EXCLUDED.completed_at),
         updated_at = now()
     WHERE user_challenges.completed_at IS NULL
  RETURNING completed_at INTO done;
  RETURN done IS NOT NULL AND p_progress >= p_target;
END
$$;

/* Unlock an achievement once. Returns true when newly unlocked. */
CREATE FUNCTION unlock_achievement(p_achievement TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := gamification_require_user(); ins INTEGER;
BEGIN
  INSERT INTO user_achievements (user_id, achievement) VALUES (uid, p_achievement) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;

/* An in-app "progress" notification to the current user (respects their preference; dedupe_key = once). */
CREATE FUNCTION notify_progress(p_type TEXT, p_title TEXT, p_message TEXT, p_action_url TEXT, p_dedupe TEXT, p_metadata JSONB DEFAULT '{}') RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := gamification_require_user(); ins INTEGER;
BEGIN
  INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
  SELECT uid, 'progress', p_type, p_title, p_message, p_action_url, coalesce(p_metadata, '{}'), p_dedupe
   WHERE NOT EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = uid AND NOT np.in_app_progress)
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;

/*
 * Leaderboard of one month (optionally one league): rank by XP earned in the
 * month, display name per each user's privacy choice, never financial data.
 * Hidden users are excluded, except the caller's own row.
 */
CREATE FUNCTION leaderboard(p_period TEXT, p_league TEXT DEFAULT NULL, p_limit INTEGER DEFAULT 20)
RETURNS TABLE (rank INTEGER, name TEXT, anonymous BOOLEAN, is_me BOOLEAN, xp INTEGER, total_xp INTEGER, league TEXT, members INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := gamification_require_user();
BEGIN
  RETURN QUERY
  WITH board AS (
    SELECT m.user_id, m.xp, m.league, p.total_xp, p.leaderboard_visibility AS vis,
           coalesce(nullif(btrim(u.display_name), ''), nullif(split_part(btrim(coalesce(u.full_name, '')), ' ', 1), '')) AS display
      FROM league_memberships m
      JOIN gamification_profiles p ON p.user_id = m.user_id
      JOIN users u ON u.id = m.user_id
     WHERE m.period = p_period AND m.xp > 0 AND u.status = 'active'
       AND (p_league IS NULL OR m.league = p_league)
       AND (p.leaderboard_visibility <> 'hidden' OR m.user_id = uid)
  ),
  ranked AS (
    SELECT b.*, (row_number() OVER (ORDER BY b.xp DESC, b.user_id))::int AS rnk, (count(*) OVER ())::int AS cnt FROM board b
  )
  SELECT r.rnk,
         CASE WHEN r.user_id = uid OR (r.vis = 'public' AND r.display IS NOT NULL) THEN coalesce(r.display, 'عضو')
              ELSE 'عضو #' || upper(substr(md5('pfm-leaderboard:' || r.user_id), 1, 4)) END,
         NOT (r.user_id = uid OR (r.vis = 'public' AND r.display IS NOT NULL)),
         r.user_id = uid, r.xp, r.total_xp, r.league, r.cnt
    FROM ranked r
   WHERE r.rnk <= greatest(1, least(p_limit, 100)) OR r.user_id = uid
   ORDER BY r.rnk;
END
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'gamification_profile()', 'award_xp(text, text, text, text, jsonb)', 'record_financial_activity(text)',
    'save_challenge_progress(text, text, integer, integer)', 'unlock_achievement(text)',
    'notify_progress(text, text, text, text, text, jsonb)', 'leaderboard(text, text, integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO pfm_app', f);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION xp_deny(integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gamification_require_user() TO pfm_app;
`,
};
