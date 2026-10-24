import type { Migration } from './types';

/**
 * Budget threshold notifications: 25%, 50%, 75% and 100% of a month's budget.
 *
 * - budget_threshold_alerts: each threshold a budget reached, once per
 *   budget (one category, or all budgeted categories together = "overall")
 *   and month, with the spending and budget at that moment. The primary key
 *   is what makes it once: recalculating, reloading, retrying the same
 *   request or concurrent requests add nothing; spending that drops and rises
 *   again in the same month is not a new crossing; a new month starts afresh.
 *   Recorded whether or not a notification is shown (turning notices off
 *   and on again doesn't replay old crossings). Users read and add their own
 *   rows only (Row Level Security); nothing changes or deletes them.
 * - notification_preferences.in_app_budget: budget notices on / off (on by
 *   default), separate from device (push) notifications.
 * - notify_budget(): the notice itself, created for the current user only
 *   when in_app_budget is on (the app role cannot write notifications
 *   directly), once per dedupe key.
 * Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0067_budget_threshold_alerts',
  sql: /* sql */ `
CREATE TABLE budget_threshold_alerts (
  user_id    INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  period     CHAR(7)       NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  scope_key  TEXT          NOT NULL CHECK (scope_key ~ '^(overall|category:[0-9]{1,10})$'),
  threshold  SMALLINT      NOT NULL CHECK (threshold IN (25, 50, 75, 100)),
  spent      NUMERIC(20,2) NOT NULL CHECK (spent >= 0),
  budget     NUMERIC(20,2) NOT NULL CHECK (budget >= 0),
  crossed_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period, scope_key, threshold)
);
ALTER TABLE budget_threshold_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON budget_threshold_alerts USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON budget_threshold_alerts TO pfm_app;

ALTER TABLE notification_preferences ADD COLUMN in_app_budget BOOLEAN NOT NULL DEFAULT true;

CREATE FUNCTION notify_budget(p_title TEXT, p_message TEXT, p_action_url TEXT, p_dedupe TEXT, p_metadata JSONB DEFAULT '{}') RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid INTEGER := app_user_id(); ins INTEGER;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'budget notice: no user in scope' USING ERRCODE = '42501'; END IF;
  INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
  SELECT uid, 'financial', 'budget_threshold', p_title, p_message, p_action_url, coalesce(p_metadata, '{}'), p_dedupe
   WHERE NOT EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = uid AND NOT np.in_app_budget)
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;
REVOKE ALL ON FUNCTION notify_budget(text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_budget(text, text, text, text, jsonb) TO pfm_app;
`,
};
