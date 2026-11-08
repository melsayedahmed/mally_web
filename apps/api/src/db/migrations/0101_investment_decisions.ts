import type { Migration } from './types';

/**
 * Investment Decision Intelligence.
 * - investment_portfolios: your partial profit-taking and stop rules (share to sell at each target,
 *   maximum loss from cost, trailing stop and when it starts). Existing portfolios get the defaults;
 *   no other column or row changes.
 * - investment_decision_states: the last decision per held stock, so a notification is sent only when
 *   a decision changes materially (episode), a target is touched or a stop is triggered. It holds no
 *   price of its own beyond what was evaluated, and no trade: nothing is executed or recorded.
 * - notify_investment_decision: the in-app notification (once per dedupe key; respects the
 *   "financial" preference), the same pattern as the concentration and price alerts.
 * Row Level Security on the new table (tenant_isolation); no existing policy, grant or trigger changes.
 */
export const migration: Migration = {
  id: '0101_investment_decisions',
  sql: /* sql */ `
ALTER TABLE investment_portfolios
  ADD COLUMN exit_target1_percent SMALLINT NOT NULL DEFAULT 25 CHECK (exit_target1_percent BETWEEN 0 AND 100),
  ADD COLUMN exit_target2_percent SMALLINT NOT NULL DEFAULT 25 CHECK (exit_target2_percent BETWEEN 0 AND 100),
  ADD COLUMN exit_target3_percent SMALLINT NOT NULL DEFAULT 25 CHECK (exit_target3_percent BETWEEN 0 AND 100),
  ADD COLUMN exit_stop_loss_percent NUMERIC(5,2) NOT NULL DEFAULT 15 CHECK (exit_stop_loss_percent BETWEEN 1 AND 90),
  ADD COLUMN exit_trailing_percent NUMERIC(5,2) DEFAULT 10 CHECK (exit_trailing_percent IS NULL OR exit_trailing_percent BETWEEN 1 AND 50),
  ADD COLUMN exit_trailing_activation_percent NUMERIC(5,2) NOT NULL DEFAULT 15 CHECK (exit_trailing_activation_percent BETWEEN 0 AND 500),
  ADD CONSTRAINT ck_investment_portfolios_exit_sum CHECK (exit_target1_percent + exit_target2_percent + exit_target3_percent <= 100);

CREATE TABLE investment_decision_states (
  id            INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id  INTEGER       NOT NULL,
  asset_id      INTEGER       NOT NULL,
  decision      TEXT          NOT NULL CHECK (decision IN ('hold', 'hold_with_caution', 'partial_take_profit', 'sell', 'stop_loss', 'wait_for_data')),
  episode       INTEGER       NOT NULL DEFAULT 1 CHECK (episode >= 1),
  price         NUMERIC(18,4) CHECK (price > 0),
  price_date    DATE,
  evaluated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  changed_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_decision_states_asset UNIQUE (asset_id),
  CONSTRAINT fk_investment_decision_states_asset FOREIGN KEY (user_id, asset_id) REFERENCES investment_assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_decision_states_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_investment_decision_states_portfolio ON investment_decision_states (user_id, portfolio_id);
ALTER TABLE investment_decision_states ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON investment_decision_states USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_investment_decision_states_updated_at BEFORE UPDATE ON investment_decision_states FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_decision_states TO pfm_app;

/* The in-app notification of a decision event of the current user's stock (once per key; respects the "financial" preference). */
CREATE FUNCTION notify_investment_decision(p_asset_id INTEGER, p_key TEXT, p_title TEXT, p_message TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid INTEGER := app_user_id();
  a   RECORD;
  ins INTEGER;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'investment decisions: no user in scope' USING ERRCODE = '42501'; END IF;
  IF p_key IS NULL OR p_key !~ '^[a-z0-9_.:-]{1,120}$' THEN RAISE EXCEPTION 'investment decisions: invalid key' USING ERRCODE = '22023'; END IF;
  SELECT s.portfolio_id, s.decision, s.episode
    INTO a
    FROM investment_decision_states s
   WHERE s.asset_id = p_asset_id AND s.user_id = uid;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
  SELECT uid, 'financial', 'investment_decision', left(p_title, 160), left(p_message, 1000), '/investments/intelligence/risk?portfolio=' || a.portfolio_id,
         jsonb_build_object('assetId', p_asset_id, 'decision', a.decision, 'episode', a.episode),
         'investment_decision:' || p_asset_id || ':' || p_key
   WHERE NOT EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = uid AND NOT np.in_app_financial)
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;
REVOKE ALL ON FUNCTION notify_investment_decision(INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_investment_decision(INTEGER, TEXT, TEXT, TEXT) TO pfm_app;
`,
};
