import type { Migration } from './types';

/**
 * One lock order for an account's gamification: the account's XP lock (advisory, key 4711 + user id, held to
 * the end of the transaction) first, then its profile row (gamification_profiles) and the rest.
 *
 * award_xp() and award_stock_points() already take the XP lock before they touch the profile. Two functions
 * did not, and production recorded deadlocks between them (2026-11-21, 2026-11-27):
 *   - record_financial_activity() locked and updated the profile row (the streak), and the caller then awarded
 *     XP (waiting for the XP lock);
 *   - another request of the same account held the XP lock (an award) and then called gamification_profile(),
 *     whose insert-if-missing waited for that uncommitted profile update.
 *
 * Now:
 *   - record_financial_activity() takes the XP lock first (the same lock award_xp() takes next is then already
 *     held by this transaction: taking it again never waits);
 *   - gamification_profile() only reads an existing profile (a plain read never waits for a lock), and creates a
 *     missing one under the XP lock;
 *   - gamification_lock() takes the signed-in account's XP lock, for the app's own writes (level seen,
 *     leaderboard visibility, challenge and achievement evaluation) to follow the same order.
 *
 * Results are unchanged: the same rows, streaks and XP; only the order in which locks are taken changes.
 */
export const migration: Migration = {
  id: '0118_gamification_lock_order',
  sql: /* sql */ `
CREATE OR REPLACE FUNCTION gamification_profile() RETURNS SETOF gamification_profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE uid INTEGER := gamification_require_user();
BEGIN
  -- An existing profile: read only (never waits for another transaction's lock on it).
  RETURN QUERY SELECT * FROM gamification_profiles WHERE user_id = uid;
  IF FOUND THEN RETURN; END IF;
  -- A missing one is created under the account's XP lock, like every write to the profile.
  PERFORM pg_advisory_xact_lock(4711, uid);
  INSERT INTO gamification_profiles (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
  RETURN QUERY SELECT * FROM gamification_profiles WHERE user_id = uid;
END
$$;

CREATE OR REPLACE FUNCTION record_financial_activity(p_feature TEXT)
RETURNS TABLE (streak INTEGER, started DATE, advanced BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid INTEGER := gamification_require_user();
  d   DATE := current_date;
  p   gamification_profiles;
BEGIN
  -- The account's XP lock before its profile row (award_xp's order).
  PERFORM pg_advisory_xact_lock(4711, uid);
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

-- The signed-in account's XP lock (to the end of the transaction), before the app writes its gamification rows.
CREATE OR REPLACE FUNCTION gamification_lock() RETURNS void
LANGUAGE sql SET search_path = public, pg_temp AS $$
  SELECT pg_advisory_xact_lock(4711, gamification_require_user());
$$;
GRANT EXECUTE ON FUNCTION gamification_lock() TO pfm_app;
`,
};
