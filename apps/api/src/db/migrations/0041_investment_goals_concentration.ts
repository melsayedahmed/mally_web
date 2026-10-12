import type { Migration } from './types';

/**
 * Investment goals and concentration alerts (additive only: no existing row
 * is changed; existing portfolios get the default thresholds, existing
 * stocks no sector).
 *
 * - investment_portfolios.concentration_high_limit / sector_limit: the
 *   higher-severity threshold for one stock and the threshold for one sector
 *   (concentration_limit, from 0039, stays the warning threshold for a stock).
 * - investment_assets.sector: your own classification of a stock (optional,
 *   never filled in automatically).
 * - investment_goals (+ investment_goal_portfolios): goals measured from the
 *   portfolios' figures — portfolio value, combined value, realized profit or
 *   received dividend income. Progress is computed, never stored; "locked" is
 *   your explicit confirmation of a reached goal (with the amount then).
 * - investment_concentration_alerts: one row per portfolio and stock / sector
 *   over a threshold, with its state (open, acknowledged, resolved) and an
 *   episode number that changes only when it is (re)opened — so a refresh
 *   never repeats an alert.
 * - notify_concentration_alert(): posts the in-app notification of an open
 *   alert of the current user once per episode (dedupe key), respecting the
 *   "financial" in-app preference. Users cannot insert notifications
 *   directly; this function only acts for app_user_id() and its own alert.
 */
export const migration: Migration = {
  id: '0041_investment_goals_concentration',
  sql: /* sql */ `
ALTER TABLE investment_portfolios
  ADD COLUMN concentration_high_limit NUMERIC(5,2) NOT NULL DEFAULT 40 CHECK (concentration_high_limit BETWEEN 5 AND 100),
  ADD COLUMN sector_limit NUMERIC(5,2) NOT NULL DEFAULT 50 CHECK (sector_limit BETWEEN 5 AND 100);

ALTER TABLE investment_assets ADD COLUMN sector TEXT CHECK (sector IS NULL OR length(btrim(sector)) BETWEEN 1 AND 60);

CREATE TABLE investment_goals (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name            TEXT          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  goal_type       TEXT          NOT NULL CHECK (goal_type IN ('portfolio_value', 'combined_value', 'realized_profit', 'dividend_income')),
  target_amount   NUMERIC(14,2) NOT NULL CHECK (target_amount > 0),
  target_date     DATE,
  start_date      DATE,
  dividend_period TEXT          CHECK (dividend_period IN ('monthly_average', 'trailing_12m', 'calendar_year', 'since_start')),
  notes           TEXT          CHECK (length(notes) <= 500),
  status          TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'archived')),
  locked_at       TIMESTAMPTZ,
  locked_amount   NUMERIC(14,2),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_goals_user_id UNIQUE (user_id, id),
  CONSTRAINT ck_investment_goals_period CHECK ((goal_type = 'dividend_income') = (dividend_period IS NOT NULL)),
  CONSTRAINT ck_investment_goals_start CHECK (dividend_period IS DISTINCT FROM 'since_start' OR start_date IS NOT NULL),
  CONSTRAINT ck_investment_goals_dates CHECK (start_date IS NULL OR target_date IS NULL OR start_date <= target_date),
  -- Lock details come together; a locked goal has them (an archived one may keep them, to be restored as locked).
  CONSTRAINT ck_investment_goals_lock_pair CHECK ((locked_at IS NULL) = (locked_amount IS NULL)),
  CONSTRAINT ck_investment_goals_locked CHECK (status <> 'locked' OR locked_at IS NOT NULL),
  CONSTRAINT ck_investment_goals_active CHECK (status <> 'active' OR locked_at IS NULL)
);
CREATE INDEX idx_investment_goals_user ON investment_goals (user_id, status, created_at);

CREATE TABLE investment_goal_portfolios (
  user_id      INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  goal_id      INTEGER NOT NULL,
  portfolio_id INTEGER NOT NULL,
  PRIMARY KEY (goal_id, portfolio_id),
  CONSTRAINT fk_investment_goal_portfolios_goal FOREIGN KEY (user_id, goal_id) REFERENCES investment_goals (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_goal_portfolios_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_investment_goal_portfolios_portfolio ON investment_goal_portfolios (portfolio_id);

CREATE TABLE investment_concentration_alerts (
  id                  INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id        INTEGER      NOT NULL,
  scope               TEXT         NOT NULL CHECK (scope IN ('stock', 'sector')),
  subject_key         TEXT         NOT NULL CHECK (length(subject_key) BETWEEN 1 AND 80),
  label               TEXT         NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 160),
  level               TEXT         NOT NULL CHECK (level IN ('warning', 'high')),
  weight              NUMERIC(5,2) NOT NULL CHECK (weight BETWEEN 0 AND 100),
  threshold           NUMERIC(5,2) NOT NULL CHECK (threshold BETWEEN 5 AND 100),
  state               TEXT         NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'acknowledged', 'resolved')),
  episode             INTEGER      NOT NULL DEFAULT 1 CHECK (episode >= 1),
  price_date          DATE,
  stale               BOOLEAN      NOT NULL DEFAULT false,
  complete            BOOLEAN      NOT NULL DEFAULT true,
  detected_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  checked_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  acknowledged_at     TIMESTAMPTZ,
  acknowledged_weight NUMERIC(5,2),
  acknowledged_level  TEXT         CHECK (acknowledged_level IN ('warning', 'high')),
  resolved_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_concentration_alerts_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_investment_concentration_alerts_subject UNIQUE (portfolio_id, scope, subject_key),
  CONSTRAINT fk_investment_concentration_alerts_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_investment_concentration_alerts_ack CHECK ((state = 'acknowledged') = (acknowledged_at IS NOT NULL)),
  CONSTRAINT ck_investment_concentration_alerts_resolved CHECK ((state = 'resolved') = (resolved_at IS NOT NULL))
);
CREATE INDEX idx_investment_concentration_alerts_live ON investment_concentration_alerts (user_id, portfolio_id) WHERE state <> 'resolved';

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['investment_goals', 'investment_goal_portfolios', 'investment_concentration_alerts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
CREATE TRIGGER trg_investment_goals_updated_at BEFORE UPDATE ON investment_goals FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_concentration_alerts_updated_at BEFORE UPDATE ON investment_concentration_alerts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_goals, investment_goal_portfolios, investment_concentration_alerts TO pfm_app;

/* The in-app notification of an open concentration alert of the current user (once per episode; respects the "financial" preference). */
CREATE FUNCTION notify_concentration_alert(p_alert_id INTEGER, p_title TEXT, p_message TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid INTEGER := app_user_id();
  a   RECORD;
  ins INTEGER;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'concentration alerts: no user in scope' USING ERRCODE = '42501'; END IF;
  SELECT c.id, c.portfolio_id, c.episode, c.weight, c.threshold, c.scope
    INTO a
    FROM investment_concentration_alerts c
   WHERE c.id = p_alert_id AND c.user_id = uid AND c.state = 'open';
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
  SELECT uid, 'financial', 'investment_concentration', left(p_title, 160), left(p_message, 1000), '/investments/' || a.portfolio_id,
         jsonb_build_object('alertId', a.id, 'scope', a.scope, 'weight', a.weight, 'threshold', a.threshold),
         'investment_concentration:' || a.id || ':' || a.episode
   WHERE NOT EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = uid AND NOT np.in_app_financial)
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;
REVOKE ALL ON FUNCTION notify_concentration_alert(INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_concentration_alert(INTEGER, TEXT, TEXT) TO pfm_app;
`,
};
