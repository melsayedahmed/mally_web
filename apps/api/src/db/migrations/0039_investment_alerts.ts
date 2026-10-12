import type { Migration } from './types';

/**
 * Investment price alerts and the concentration threshold (additive only: no
 * existing row is changed; existing portfolios get the default threshold).
 *
 * - investment_portfolios.concentration_limit: a holding above this share of
 *   the portfolio's market value is flagged (a concentration measure, not a
 *   forecast).
 * - investment_alerts: one rule per row on one stock of one of the user's
 *   portfolios (owned or only watched): price at / above, at / below, or a
 *   percentage move from a reference price. Only a price recorded after the
 *   alert was (re)armed can trigger it; triggering is one-shot (triggered_at
 *   is set once, atomically) until the user re-arms it.
 * - notify_investment_alert(): posts the in-app notification for a triggered
 *   alert of the current user, once per arming (dedupe key), respecting the
 *   user's "financial" in-app preference. Users cannot insert notifications
 *   directly; this function only acts for app_user_id() and its own alert.
 */
export const migration: Migration = {
  id: '0039_investment_alerts',
  sql: /* sql */ `
ALTER TABLE investment_portfolios
  ADD COLUMN concentration_limit NUMERIC(5,2) NOT NULL DEFAULT 25 CHECK (concentration_limit BETWEEN 5 AND 100);

CREATE TABLE investment_alerts (
  id                   INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id              INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id             INTEGER       NOT NULL,
  condition            TEXT          NOT NULL CHECK (condition IN ('price_above', 'price_below', 'change_up', 'change_down')),
  target_price         NUMERIC(18,4) CHECK (target_price > 0),
  reference_price      NUMERIC(18,4) CHECK (reference_price > 0),
  change_percent       NUMERIC(6,2)  CHECK (change_percent > 0 AND change_percent <= 1000),
  note                 TEXT          CHECK (length(note) <= 200),
  enabled              BOOLEAN       NOT NULL DEFAULT true,
  armed_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  triggered_at         TIMESTAMPTZ,
  triggered_price      NUMERIC(18,4),
  triggered_price_date DATE,
  triggered_source     TEXT          CHECK (triggered_source IN ('manual', 'provider')),
  last_checked_at      TIMESTAMPTZ,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_alerts_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_alerts_asset FOREIGN KEY (user_id, asset_id) REFERENCES investment_assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_investment_alerts_rule CHECK (
    (condition IN ('price_above', 'price_below') AND target_price IS NOT NULL AND reference_price IS NULL AND change_percent IS NULL)
    OR (condition IN ('change_up', 'change_down') AND target_price IS NULL AND reference_price IS NOT NULL AND change_percent IS NOT NULL
        AND (condition = 'change_up' OR change_percent < 100))
  ),
  CONSTRAINT ck_investment_alerts_trigger CHECK (
    (triggered_at IS NULL AND triggered_price IS NULL AND triggered_price_date IS NULL AND triggered_source IS NULL)
    OR (triggered_at IS NOT NULL AND triggered_price IS NOT NULL AND triggered_price_date IS NOT NULL AND triggered_source IS NOT NULL)
  )
);
CREATE INDEX idx_investment_alerts_asset ON investment_alerts (user_id, asset_id);
CREATE INDEX idx_investment_alerts_pending ON investment_alerts (user_id) WHERE enabled AND triggered_at IS NULL;

ALTER TABLE investment_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON investment_alerts USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_alerts TO pfm_app;
CREATE TRIGGER trg_investment_alerts_updated_at BEFORE UPDATE ON investment_alerts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

/* The in-app notification of a triggered alert of the current user (once per arming; respects the "financial" preference). */
CREATE FUNCTION notify_investment_alert(p_alert_id INTEGER, p_title TEXT, p_message TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid INTEGER := app_user_id();
  a   RECORD;
  ins INTEGER;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'investment alerts: no user in scope' USING ERRCODE = '42501'; END IF;
  SELECT al.id, al.armed_at, al.triggered_price, al.triggered_price_date, s.portfolio_id
    INTO a
    FROM investment_alerts al
    JOIN investment_assets s ON s.id = al.asset_id AND s.user_id = al.user_id
   WHERE al.id = p_alert_id AND al.user_id = uid AND al.triggered_at IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
  SELECT uid, 'financial', 'investment_price_alert', left(p_title, 160), left(p_message, 1000), '/investments/' || a.portfolio_id,
         jsonb_build_object('alertId', a.id, 'price', a.triggered_price, 'priceDate', a.triggered_price_date),
         'investment_alert:' || a.id || ':' || floor(extract(epoch FROM a.armed_at) * 1000)::bigint
   WHERE NOT EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = uid AND NOT np.in_app_financial)
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;
REVOKE ALL ON FUNCTION notify_investment_alert(INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_investment_alert(INTEGER, TEXT, TEXT) TO pfm_app;
`,
};
