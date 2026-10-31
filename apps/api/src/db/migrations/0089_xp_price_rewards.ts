import type { Migration } from './types';

/**
 * XP for keeping prices current, and XP milestone bonuses.
 *
 * - Two daily rules (10 XP each, change them in xp_rules): a stock price
 *   saved (daily_stock_prices) and a gold price saved (daily_gold_prices),
 *   each once per account per day of the app's timezone however many stocks
 *   or karats are updated — the daily key and the per-account lock of
 *   award_xp() make it exact under concurrency. The services award them in
 *   the same transaction as the save and only when a price actually changed.
 *   Not stock_*: that prefix is the stock-market tasks' (rules stock_<id>).
 * - xp_milestones: total-XP thresholds and their bonuses (configurable here);
 *   after the last one, its bonus again every repeat_every XP. A trigger on
 *   gamification_profiles grants each threshold a total crosses, whatever
 *   the source (actions, rewards, backfills — the bonus itself too), once:
 *   the key xp_milestone:<threshold>. It only grants crossings, so accounts
 *   already past a threshold get it from xp_price_backfill(), not on deploy.
 *   Milestone bonuses stay out of monthly leagues (like backfills).
 * - xp_price_backfill(account, apply): the daily price XP earned before the
 *   rules existed, and the milestones the account has reached and never been
 *   granted. Verified actions only: a stock price record's creation day (later
 *   edits have no reliable history of what changed: reported as
 *   unverifiable), a recorded gold price update (gold_price_updates, from
 *   0058); gold prices older than that history are reported as unverifiable.
 *   One award per rule and day (the daily limit), the live key (so live
 *   awards and the backfill can never both count a day), the day itself, and
 *   metadata marking it historical. apply = false only reports. Owner only.
 *   This migration does not run it: see `npm run xp:backfill -- --prices`.
 */
export const migration: Migration = {
  id: '0089_xp_price_rewards',
  sql: /* sql */ `
INSERT INTO xp_rules (action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled) VALUES
  ('daily_stock_prices', 10, 'investing', 'daily', NULL, NULL, NULL, true),
  ('daily_gold_prices', 10, 'investing', 'daily', NULL, NULL, NULL, true)
ON CONFLICT (action) DO NOTHING;

CREATE TABLE xp_milestones (
  threshold    INTEGER PRIMARY KEY CHECK (threshold > 0),
  bonus        INTEGER NOT NULL CHECK (bonus > 0),
  -- On the last threshold only: its bonus again every this many XP after it.
  repeat_every INTEGER CHECK (repeat_every > 0)
);
INSERT INTO xp_milestones (threshold, bonus, repeat_every) VALUES
  (1000, 100, NULL), (2500, 200, NULL), (5000, 300, NULL), (10000, 500, NULL), (25000, 750, NULL), (50000, 1000, 50000);
GRANT SELECT ON xp_milestones TO pfm_app;

/* Every milestone at or below a total: the listed thresholds, then the last one's repeats. */
CREATE FUNCTION xp_milestones_upto(p_total INTEGER)
RETURNS TABLE (threshold INTEGER, bonus INTEGER)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT m.threshold, m.bonus FROM xp_milestones m WHERE m.threshold <= p_total
  UNION ALL
  SELECT s::int, l.bonus
    FROM (SELECT * FROM xp_milestones ORDER BY threshold DESC LIMIT 1) l,
         generate_series(l.threshold::bigint + l.repeat_every, p_total, l.repeat_every) s
   WHERE l.repeat_every IS NOT NULL
$$;

/* The first milestone above a total (null when there is none). */
CREATE FUNCTION xp_next_milestone(p_total INTEGER)
RETURNS TABLE (threshold INTEGER, bonus INTEGER)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT * FROM (
    SELECT m.threshold, m.bonus FROM xp_milestones m WHERE m.threshold > p_total
    UNION ALL
    SELECT (l.threshold + l.repeat_every * (floor(greatest(p_total - l.threshold, 0)::numeric / l.repeat_every) + 1))::int, l.bonus
      FROM (SELECT * FROM xp_milestones ORDER BY threshold DESC LIMIT 1) l
     WHERE l.repeat_every IS NOT NULL AND p_total >= l.threshold
  ) n ORDER BY threshold LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION xp_milestones_upto(integer), xp_next_milestone(integer) TO pfm_app;

/* Grant the milestones a total crossed; the bonus's own update runs this again (a bonus can cross the next one). */
CREATE FUNCTION xp_grant_milestones()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  added INTEGER;
BEGIN
  WITH ins AS (
    INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key, metadata)
    SELECT NEW.user_id, 'xp_milestone', 'achievements', 'xp_milestone', m.bonus, 'xp_milestone:' || m.threshold,
           jsonb_build_object('threshold', m.threshold, 'league', false)
      FROM xp_milestones_upto(NEW.total_xp) m
     WHERE m.threshold > OLD.total_xp
    ON CONFLICT (user_id, dedupe_key) DO NOTHING
    RETURNING xp
  )
  SELECT coalesce(sum(xp), 0)::int INTO added FROM ins;
  IF added > 0 THEN
    UPDATE gamification_profiles SET total_xp = total_xp + added WHERE user_id = NEW.user_id;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER trg_gamification_profiles_xp_milestones AFTER UPDATE OF total_xp ON gamification_profiles
  FOR EACH ROW WHEN (NEW.total_xp > OLD.total_xp) EXECUTE FUNCTION xp_grant_milestones();

/*
 * One account's historical price XP and missing milestones. One row per
 * action and outcome: credited (written) / eligible (dry run: would be
 * written), already_rewarded, unverifiable, rule_disabled; days = the award
 * days (one per rule and day), records = the price records behind them.
 */
CREATE FUNCTION xp_price_backfill(p_user INTEGER, p_apply BOOLEAN)
RETURNS TABLE (action TEXT, status TEXT, days INTEGER, records INTEGER, xp INTEGER)
LANGUAGE plpgsql SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  total INTEGER;
  added INTEGER;
  ms    RECORD;
  more  BOOLEAN;
BEGIN
  IF p_user IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN
    RAISE EXCEPTION 'xp backfill: unknown account' USING ERRCODE = '22023';
  END IF;
  -- The live awards' lock: no other award decision for this account runs meanwhile.
  PERFORM pg_advisory_xact_lock(4711, p_user);

  DROP TABLE IF EXISTS xp_px;
  CREATE TEMP TABLE xp_px (action TEXT NOT NULL, day DATE, status TEXT NOT NULL, records INTEGER NOT NULL, xp INTEGER NOT NULL DEFAULT 0) ON COMMIT DROP;

  INSERT INTO xp_px (action, day, status, records)
  SELECT 'daily_stock_prices', created_at::date, 'eligible', count(*) FROM investment_prices WHERE user_id = p_user GROUP BY 2
  UNION ALL
  SELECT 'daily_gold_prices', recorded_at::date, 'eligible', count(*) FROM gold_price_updates WHERE user_id = p_user AND metal = 'gold' GROUP BY 2;
  -- Reported, never credited: a stock price edited on a later day, a gold price with no recorded update that day.
  INSERT INTO xp_px (action, day, status, records)
  SELECT 'daily_stock_prices', NULL::date, 'unverifiable', count(*) FROM investment_prices
   WHERE user_id = p_user AND updated_at::date <> created_at::date
  HAVING count(*) > 0
  UNION ALL
  SELECT 'daily_gold_prices', NULL::date, 'unverifiable', count(*) FROM gold_pricing g
   WHERE g.user_id = p_user AND g.metal = 'gold'
     AND NOT EXISTS (SELECT 1 FROM gold_price_updates u WHERE u.user_id = p_user AND u.metal = 'gold' AND u.karat = g.karat AND u.date = g.date)
  HAVING count(*) > 0;

  UPDATE xp_px c SET status = 'already_rewarded'
   WHERE c.day IS NOT NULL AND EXISTS (SELECT 1 FROM xp_transactions t WHERE t.user_id = p_user AND t.dedupe_key = c.action || ':' || c.day);
  UPDATE xp_px c SET status = 'rule_disabled'
   WHERE c.status = 'eligible' AND NOT EXISTS (SELECT 1 FROM xp_rules r WHERE r.action = c.action AND r.enabled);
  UPDATE xp_px c SET xp = r.xp FROM xp_rules r WHERE r.action = c.action AND c.status = 'eligible';

  SELECT coalesce(max(g.total_xp), 0) INTO total FROM gamification_profiles g WHERE g.user_id = p_user;
  DROP TABLE IF EXISTS xp_px_had;
  CREATE TEMP TABLE xp_px_had ON COMMIT DROP AS
  SELECT t.dedupe_key FROM xp_transactions t WHERE t.user_id = p_user AND t.action = 'xp_milestone';

  IF p_apply THEN
    WITH ins AS (
      INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key, day, period, metadata)
      SELECT p_user, c.action, r.category, coalesce(r.cap_group, r.action), r.xp, c.action || ':' || c.day, c.day, to_char(c.day, 'YYYY-MM'),
             jsonb_build_object('backfill', '0089_xp_price_rewards', 'records', c.records, 'historical', true, 'league', false)
        FROM xp_px c JOIN xp_rules r ON r.action = c.action
       WHERE c.status = 'eligible'
       ORDER BY c.day
      ON CONFLICT (user_id, dedupe_key) DO NOTHING
      RETURNING action AS a, day AS d
    )
    UPDATE xp_px c SET status = 'credited' FROM ins WHERE ins.a = c.action AND ins.d = c.day;
    UPDATE xp_px SET status = 'already_rewarded', xp = 0 WHERE status = 'eligible';
    SELECT coalesce(sum(c.xp), 0)::int INTO added FROM xp_px c WHERE c.status = 'credited';
    IF added > 0 THEN
      INSERT INTO gamification_profiles (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
      -- The milestone trigger grants what this crosses.
      UPDATE gamification_profiles SET total_xp = total_xp + added WHERE user_id = p_user;
    END IF;
  ELSE
    total := total + (SELECT coalesce(sum(c.xp), 0)::int FROM xp_px c WHERE c.status = 'eligible');
  END IF;

  -- Milestones reached and never granted (passed before the trigger existed); a bonus can reach the next one.
  LOOP
    IF p_apply THEN SELECT coalesce(max(g.total_xp), 0) INTO total FROM gamification_profiles g WHERE g.user_id = p_user; END IF;
    more := false;
    FOR ms IN
      SELECT m.threshold, m.bonus FROM xp_milestones_upto(total) m
       WHERE NOT EXISTS (SELECT 1 FROM xp_transactions t WHERE t.user_id = p_user AND t.dedupe_key = 'xp_milestone:' || m.threshold)
         AND NOT EXISTS (SELECT 1 FROM xp_px c WHERE c.action = 'xp_milestone' AND c.records = m.threshold)
       ORDER BY m.threshold
    LOOP
      more := true;
      IF p_apply THEN
        INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, dedupe_key, metadata)
        VALUES (p_user, 'xp_milestone', 'achievements', 'xp_milestone', ms.bonus, 'xp_milestone:' || ms.threshold,
                jsonb_build_object('threshold', ms.threshold, 'backfill', '0089_xp_price_rewards', 'league', false))
        ON CONFLICT (user_id, dedupe_key) DO NOTHING;
        IF FOUND THEN UPDATE gamification_profiles SET total_xp = total_xp + ms.bonus WHERE user_id = p_user; END IF;
      ELSE
        INSERT INTO xp_px (action, status, records, xp) VALUES ('xp_milestone', 'eligible', ms.threshold, ms.bonus);
        total := total + ms.bonus;
      END IF;
    END LOOP;
    EXIT WHEN NOT more;
  END LOOP;
  -- Applied: every milestone granted meanwhile, by this loop or by the trigger.
  IF p_apply THEN
    INSERT INTO xp_px (action, status, records, xp)
    SELECT 'xp_milestone', 'credited', 1, t.xp FROM xp_transactions t
     WHERE t.user_id = p_user AND t.action = 'xp_milestone' AND t.dedupe_key NOT IN (SELECT h.dedupe_key FROM xp_px_had h);
  END IF;

  RETURN QUERY
  SELECT c.action, c.status,
         CASE WHEN c.action = 'xp_milestone' THEN count(*)::int ELSE count(c.day)::int END,
         CASE WHEN c.action = 'xp_milestone' THEN count(*)::int ELSE sum(c.records)::int END,
         sum(c.xp)::int
    FROM xp_px c
   GROUP BY c.action, c.status
   ORDER BY 1, 2;
END
$$;
REVOKE ALL ON FUNCTION xp_price_backfill(integer, boolean) FROM PUBLIC;
`,
};
