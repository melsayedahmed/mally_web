import type { Migration } from './types';

/**
 * Financial Journey leaderboard: everyone appears by name.
 *
 * Why legacy users were still anonymous: profiles created before 0030 got
 * the column's old default 'anonymous' (0018), and 0030 changed only the
 * default — it kept every stored 'anonymous' (and turned 'hidden' into
 * 'anonymous'). leaderboard() shows a name only for 'public', so those users
 * stayed "عضو #XXXX".
 *
 * 1. Every stored value that isn't 'public' (anonymous, a leftover hidden,
 *    anything else) becomes 'public'. Only that column is written: XP,
 *    level, streaks, league, the user's names and every other setting stay
 *    as they are. Running it again changes nothing.
 * 2. 'public' is the only value from now on (NOT NULL, default 'public'),
 *    so a missing profile is created showing the name, and the anonymous
 *    choice can't come back through the API.
 * 3. leaderboard() no longer reads the setting: the name is the display
 *    name, else the first word of the full name; only a user with neither
 *    is shown as "عضو #XXXX" (flagged anonymous, since there is no name to
 *    show). It still returns only rank, name, XP, league and member count —
 *    never financial data — and keeps its signature and permissions.
 */
export const migration: Migration = {
  id: '0032_leaderboard_names',
  sql: /* sql */ `
UPDATE gamification_profiles SET leaderboard_visibility = 'public' WHERE leaderboard_visibility IS DISTINCT FROM 'public';

ALTER TABLE gamification_profiles
  ALTER COLUMN leaderboard_visibility SET DEFAULT 'public',
  ALTER COLUMN leaderboard_visibility SET NOT NULL,
  DROP CONSTRAINT IF EXISTS gamification_profiles_leaderboard_visibility_check,
  DROP CONSTRAINT IF EXISTS chk_gamification_profiles_visibility,
  ADD CONSTRAINT chk_gamification_profiles_visibility CHECK (leaderboard_visibility = 'public');

CREATE OR REPLACE FUNCTION leaderboard(p_period TEXT, p_league TEXT DEFAULT NULL, p_limit INTEGER DEFAULT 20)
RETURNS TABLE (rank INTEGER, name TEXT, anonymous BOOLEAN, is_me BOOLEAN, xp INTEGER, total_xp INTEGER, league TEXT, members INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := gamification_require_user();
BEGIN
  RETURN QUERY
  WITH board AS (
    SELECT m.user_id, m.xp, m.league, p.total_xp,
           coalesce(nullif(btrim(u.display_name), ''), nullif(split_part(btrim(coalesce(u.full_name, '')), ' ', 1), '')) AS display
      FROM league_memberships m
      JOIN gamification_profiles p ON p.user_id = m.user_id
      JOIN users u ON u.id = m.user_id
     WHERE m.period = p_period AND m.xp > 0 AND u.status = 'active'
       AND (p_league IS NULL OR m.league = p_league)
  ),
  ranked AS (
    SELECT b.*, (row_number() OVER (ORDER BY b.xp DESC, b.user_id))::int AS rnk, (count(*) OVER ())::int AS cnt FROM board b
  )
  SELECT r.rnk,
         coalesce(r.display, 'عضو #' || upper(substr(md5('pfm-leaderboard:' || r.user_id), 1, 4))),
         r.display IS NULL,
         r.user_id = uid, r.xp, r.total_xp, r.league, r.cnt
    FROM ranked r
   WHERE r.rnk <= greatest(1, least(p_limit, 100)) OR r.user_id = uid
   ORDER BY r.rnk;
END
$$;
`,
};
