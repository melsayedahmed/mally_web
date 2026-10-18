import type { Migration } from './types';

/** [action, xp, category, cap_group, monthly_cap] — starting values (per record); change them in xp_rules. */
type Rule = [string, number, string, string, number];

const PER_RECORD: Rule[] = [
  ['freelance_client_created', 5, 'organizing', 'freelance_clients', 5],
  ['freelance_project_created', 15, 'planning', 'freelance_projects', 5],
  ['installment_plan_created', 15, 'planning', 'installment_plans', 5],
  // Shares the investments cap with gold purchases and certificates (5 records a month together).
  ['gold_sale_recorded', 15, 'investing', 'investments', 5],
  ['cloud_created', 20, 'planning', 'clouds', 3],
  // Shares the categories cap with expense categories (5 a month together).
  ['income_source_created', 5, 'organizing', 'categories', 5],
];

/**
 * XP coverage: rules for the features added after the gamification launch,
 * and a historical backfill that runs only when asked.
 *
 * - New xp_rules (one per created record, monthly caps against
 *   create / delete farming, like every per-record rule): freelance clients
 *   and projects, card installment purchases, gold sales, savings clouds,
 *   income sources; zakat calculations once a month. Card purchases reuse
 *   expense_created (a card purchase is an expense) and a new card reuses
 *   wallet_created (it is a wallet) — the same rules, keys and caps, so one
 *   record is never counted twice.
 * - award_xp(): the same function, with four more tables a record award may
 *   reference (freelance_clients, freelance_projects,
 *   credit_card_installment_plans, investment_clouds). Nothing else changes.
 * - xp_coverage_backfill(account, apply): the XP the account earned under
 *   these rules before they existed. The candidates are the account's own
 *   records; left out: records already rewarded (the same ledger key, or any
 *   award that references the same record), cancelled installment purchases,
 *   imported rows, the starter income sources created with the account,
 *   card expenses that cannot be shown to be purchases (no
 *   request id), and whatever the monthly cap of the record's month leaves
 *   no room for after the awards already in it. Each award is written with
 *   the live key (so live awards and the backfill can never both count a
 *   record), the record's own day, and metadata marking it historical; the
 *   total grows by exactly the rows inserted; monthly leagues are not
 *   rewritten (as in 0050). It takes the live awards' per-account lock.
 *   apply = false only reports. Owner only (the app role cannot call it).
 *   This migration does not run it: see `npm run xp:backfill`.
 */
export const migration: Migration = {
  id: '0066_xp_coverage',
  sql: /* sql */ `
INSERT INTO xp_rules (action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled) VALUES
${PER_RECORD.map(([a, xp, cat, grp, cap]) => `  ('${a}', ${xp}, '${cat}', 'per_ref', '${grp}', NULL, ${cap}, true)`).join(',\n')},
  ('zakat_calculated', 30, 'planning', 'monthly', NULL, NULL, NULL, true)
ON CONFLICT (action) DO NOTHING;

CREATE OR REPLACE FUNCTION award_xp(p_action TEXT, p_ref_type TEXT DEFAULT NULL, p_ref_id TEXT DEFAULT NULL, p_period TEXT DEFAULT NULL, p_metadata JSONB DEFAULT '{}')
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
                          'wallets', 'expense_categories', 'income_sources', 'loans', 'debts', 'associations',
                          'freelance_clients', 'freelance_projects', 'credit_card_installment_plans', 'investment_clouds') THEN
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

/*
 * One account's historical XP for the rules above. Returns one row per action
 * and outcome: credited (written) / eligible (dry run: would be written),
 * already_rewarded, over_cap, cancelled, imported, seeded, unverifiable, rule_disabled.
 */
CREATE FUNCTION xp_coverage_backfill(p_user INTEGER, p_apply BOOLEAN)
RETURNS TABLE (action TEXT, status TEXT, records INTEGER, xp INTEGER)
LANGUAGE plpgsql SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  added INTEGER;
BEGIN
  IF p_user IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN
    RAISE EXCEPTION 'xp backfill: unknown account' USING ERRCODE = '22023';
  END IF;
  -- The live awards' lock: no other award decision for this account runs meanwhile.
  PERFORM pg_advisory_xact_lock(4711, p_user);

  DROP TABLE IF EXISTS xp_cov;
  CREATE TEMP TABLE xp_cov (
    n           INTEGER     GENERATED ALWAYS AS IDENTITY,
    action      TEXT        NOT NULL,
    ref_type    TEXT,
    ref_id      TEXT,
    period      TEXT,
    occurred_at TIMESTAMPTZ NOT NULL,
    status      TEXT        NOT NULL,
    key         TEXT
  ) ON COMMIT DROP;

  INSERT INTO xp_cov (action, ref_type, ref_id, occurred_at, status)
  SELECT 'freelance_client_created', 'freelance_clients', id::text, created_at, 'eligible' FROM freelance_clients WHERE user_id = p_user
  UNION ALL
  SELECT 'freelance_project_created', 'freelance_projects', id::text, created_at, 'eligible' FROM freelance_projects WHERE user_id = p_user
  UNION ALL
  SELECT 'installment_plan_created', 'credit_card_installment_plans', id::text, created_at,
         CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'eligible' END
    FROM credit_card_installment_plans WHERE user_id = p_user
  UNION ALL
  SELECT 'gold_sale_recorded', 'gold_transactions', id::text, created_at,
         CASE WHEN import_batch_id IS NOT NULL THEN 'imported' ELSE 'eligible' END
    FROM gold_transactions WHERE user_id = p_user AND type = 'sell'
  UNION ALL
  SELECT 'cloud_created', 'investment_clouds', id::text, created_at, 'eligible' FROM investment_clouds WHERE user_id = p_user
  UNION ALL
  -- The starter sources every account gets are created with the account (seed_workspace(), in the
  -- registration transaction), most with is_system = false: anything from then or before is not the user's.
  SELECT 'income_source_created', 'income_sources', id::text, created_at,
         CASE WHEN import_batch_id IS NOT NULL THEN 'imported'
              WHEN created_at <= (SELECT u.created_at FROM users u WHERE u.id = p_user) THEN 'seeded'
              ELSE 'eligible' END
    FROM income_sources WHERE user_id = p_user AND NOT is_system
  UNION ALL
  -- A card is a wallet: wallet_created for the card's own wallet.
  SELECT 'wallet_created', 'wallets', wallet_id::text, created_at, 'eligible' FROM credit_cards WHERE user_id = p_user
  UNION ALL
  -- A card purchase is an expense on the card. Only a purchase carries a request id; other expenses
  -- on a card (fees, deductions, schedules, older purchases) cannot be told apart and are left out.
  -- An installment purchase's expenses belong to the plan (installment_plan_created).
  SELECT 'expense_created', 'expense_transactions', ch.source_id::text, e.created_at,
         CASE WHEN ch.request_id IS NULL THEN 'unverifiable' ELSE 'eligible' END
    FROM credit_card_charges ch
    JOIN expense_transactions e ON e.user_id = ch.user_id AND e.id = ch.source_id
   WHERE ch.user_id = p_user AND ch.movement_kind = 'expense'
     AND NOT EXISTS (SELECT 1 FROM credit_card_installment_plans p
                      WHERE p.user_id = p_user AND ch.source_id IN (p.purchase_expense_id, p.interest_expense_id, p.fees_expense_id));

  -- A zakat calculation: once a month (the month of the first one saved).
  INSERT INTO xp_cov (action, period, occurred_at, status)
  SELECT 'zakat_calculated', to_char(created_at, 'YYYY-MM'), min(created_at), 'eligible'
    FROM zakat_calculations WHERE user_id = p_user GROUP BY to_char(created_at, 'YYYY-MM');

  UPDATE xp_cov SET key = CASE WHEN ref_type IS NULL THEN action || ':' || period ELSE action || ':' || ref_type || ':' || ref_id END;

  -- Already rewarded: the same key, or any award that references the same record.
  UPDATE xp_cov c SET status = 'already_rewarded'
   WHERE EXISTS (SELECT 1 FROM xp_transactions t
                  WHERE t.user_id = p_user
                    AND (t.dedupe_key = c.key OR (c.ref_type IS NOT NULL AND t.reference_type = c.ref_type AND t.reference_id = c.ref_id)));
  UPDATE xp_cov c SET status = 'rule_disabled'
   WHERE c.status = 'eligible' AND NOT EXISTS (SELECT 1 FROM xp_rules r WHERE r.action = c.action AND r.enabled);

  -- Monthly caps, per cap group and month of the record: what the awards already in that month leave.
  WITH ranked AS (
    SELECT c.n, coalesce(r.cap_group, r.action) AS grp, to_char(c.occurred_at, 'YYYY-MM') AS m, r.monthly_cap AS cap,
           row_number() OVER (PARTITION BY coalesce(r.cap_group, r.action), to_char(c.occurred_at, 'YYYY-MM') ORDER BY c.occurred_at, c.n) AS rnk
      FROM xp_cov c JOIN xp_rules r ON r.action = c.action
     WHERE c.status = 'eligible' AND r.monthly_cap IS NOT NULL
  ), used AS (
    SELECT t.cap_group AS grp, to_char(t.day, 'YYYY-MM') AS m, count(*)::int AS n
      FROM xp_transactions t WHERE t.user_id = p_user GROUP BY 1, 2
  )
  UPDATE xp_cov c SET status = 'over_cap'
    FROM ranked k LEFT JOIN used u ON u.grp = k.grp AND u.m = k.m
   WHERE c.n = k.n AND k.rnk > k.cap - coalesce(u.n, 0);

  IF p_apply THEN
    WITH ins AS (
      INSERT INTO xp_transactions (user_id, action, category, cap_group, xp, reference_type, reference_id, dedupe_key, day, period, metadata)
      SELECT p_user, c.action, r.category, coalesce(r.cap_group, r.action), r.xp, c.ref_type, c.ref_id, c.key,
             c.occurred_at::date, to_char(c.occurred_at, 'YYYY-MM'),
             jsonb_build_object('backfill', '0066_xp_coverage', 'occurredAt', c.occurred_at, 'historical', true, 'league', false)
        FROM xp_cov c JOIN xp_rules r ON r.action = c.action
       WHERE c.status = 'eligible'
       ORDER BY c.occurred_at, c.n
      ON CONFLICT (user_id, dedupe_key) DO NOTHING
      RETURNING dedupe_key
    )
    UPDATE xp_cov c SET status = 'credited' FROM ins WHERE ins.dedupe_key = c.key;
    -- Not inserted (a key that appeared meanwhile): already rewarded.
    UPDATE xp_cov SET status = 'already_rewarded' WHERE status = 'eligible';
    SELECT coalesce(sum(r.xp), 0)::int INTO added FROM xp_cov c JOIN xp_rules r ON r.action = c.action WHERE c.status = 'credited';
    IF added > 0 THEN
      INSERT INTO gamification_profiles (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
      UPDATE gamification_profiles SET total_xp = total_xp + added WHERE user_id = p_user;
    END IF;
  END IF;

  RETURN QUERY
  SELECT c.action, c.status, count(*)::int,
         CASE WHEN c.status IN ('credited', 'eligible') THEN (count(*) * max(r.xp))::int ELSE 0 END
    FROM xp_cov c LEFT JOIN xp_rules r ON r.action = c.action
   GROUP BY c.action, c.status
   ORDER BY 1, 2;
END
$$;
REVOKE ALL ON FUNCTION xp_coverage_backfill(integer, boolean) FROM PUBLIC;
`,
};
