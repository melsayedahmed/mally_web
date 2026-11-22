import type { Migration } from './types';

/**
 * Profile photos on the leaderboards: other members see a member's photo, not
 * only its owner.
 *
 * 1. user_avatars.public_key: a random key per photo (a new one on every
 *    upload), the only handle another member gets for it — never the user id.
 *    GET /api/avatars/:key serves it to signed-in members. Existing photos get
 *    their own random key here; the photo, its type, size and date stay as
 *    they are.
 * 2. leaderboard() also returns that key (avatar, null without a photo). It is
 *    the same function otherwise — same rows, names, ranks and permissions —
 *    and still returns nothing financial. Its result type changes, so it is
 *    dropped and created again with the same grants.
 * No financial table, row, policy or grant changes.
 */
export const migration: Migration = {
  id: '0112_public_avatars',
  sql: /* sql */ `
ALTER TABLE user_avatars ADD COLUMN public_key TEXT NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');
ALTER TABLE user_avatars ADD CONSTRAINT uq_user_avatars_public_key UNIQUE (public_key);

DROP FUNCTION leaderboard(text, text, integer);
CREATE FUNCTION leaderboard(p_period TEXT, p_league TEXT DEFAULT NULL, p_limit INTEGER DEFAULT 20)
RETURNS TABLE (rank INTEGER, name TEXT, anonymous BOOLEAN, is_me BOOLEAN, xp INTEGER, total_xp INTEGER, league TEXT, members INTEGER, avatar TEXT)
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
         r.user_id = uid, r.xp, r.total_xp, r.league, r.cnt,
         a.public_key
    FROM ranked r
    LEFT JOIN user_avatars a ON a.user_id = r.user_id
   WHERE r.rnk <= greatest(1, least(p_limit, 100)) OR r.user_id = uid
   ORDER BY r.rnk;
END
$$;
REVOKE ALL ON FUNCTION leaderboard(text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leaderboard(text, text, integer) TO pfm_app;
`,
};
