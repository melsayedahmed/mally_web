import type { Migration } from './types';

/**
 * Financial intelligence (packages/shared/src/insights):
 *
 * - net_worth_snapshots: the account's net worth once a day (the monthly report's own figures: total assets,
 *   total liabilities, net worth, liquidity and each part), so its history can be shown. Written by the daily job
 *   and when the net worth page is opened (one row per account and day, replaced the same day). Nothing is ever
 *   written for a day before the first snapshot.
 * - alert_settings: the account's own alert thresholds (low balance, spending change percent, minimum amount,
 *   days ahead for due payments) and which alerts are shown. No row = the defaults.
 * - insight_dismissals: alerts, anomalies and suggestions the user dismissed (by their stable key), so they are
 *   not raised again.
 *
 * Row-level security like every user table (tenant_isolation, user_id = app_user_id()). New tables only: no
 * existing row, amount, balance or report changes.
 */
export const migration: Migration = {
  id: '0129_insights_net_worth_alerts',
  sql: /* sql */ `
CREATE TABLE net_worth_snapshots (
  user_id            INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  day                DATE          NOT NULL,
  currency           CHAR(3)       NOT NULL,
  total_assets       NUMERIC(20,2) NOT NULL,
  total_liabilities  NUMERIC(20,2) NOT NULL CHECK (total_liabilities >= 0),
  net_worth          NUMERIC(20,2) NOT NULL,
  liquidity          NUMERIC(20,2) NOT NULL,
  breakdown          JSONB         NOT NULL DEFAULT '{}'::jsonb,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day),
  CONSTRAINT ck_net_worth_snapshots_net CHECK (net_worth = total_assets - total_liabilities)
);
ALTER TABLE net_worth_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON net_worth_snapshots USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_net_worth_snapshots_updated_at BEFORE UPDATE ON net_worth_snapshots FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE ON net_worth_snapshots TO pfm_app;

CREATE TABLE alert_settings (
  user_id                  INTEGER       PRIMARY KEY DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  low_balance_enabled      BOOLEAN       NOT NULL DEFAULT true,
  low_balance_threshold    NUMERIC(14,2) NOT NULL DEFAULT 1000 CHECK (low_balance_threshold >= 0),
  spending_change_enabled  BOOLEAN       NOT NULL DEFAULT true,
  spending_change_percent  INTEGER       NOT NULL DEFAULT 30 CHECK (spending_change_percent BETWEEN 10 AND 500),
  anomalies_enabled        BOOLEAN       NOT NULL DEFAULT true,
  forecast_enabled         BOOLEAN       NOT NULL DEFAULT true,
  budget_enabled           BOOLEAN       NOT NULL DEFAULT true,
  due_enabled              BOOLEAN       NOT NULL DEFAULT true,
  due_days                 INTEGER       NOT NULL DEFAULT 3 CHECK (due_days BETWEEN 1 AND 30),
  certificates_enabled     BOOLEAN       NOT NULL DEFAULT true,
  min_amount               NUMERIC(14,2) NOT NULL DEFAULT 100 CHECK (min_amount >= 0),
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ   NOT NULL DEFAULT now()
);
ALTER TABLE alert_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_settings USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_alert_settings_updated_at BEFORE UPDATE ON alert_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE ON alert_settings TO pfm_app;

CREATE TABLE insight_dismissals (
  user_id       INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  key           TEXT         NOT NULL CHECK (char_length(key) BETWEEN 1 AND 200),
  dismissed_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
ALTER TABLE insight_dismissals ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON insight_dismissals USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON insight_dismissals TO pfm_app;
`,
};
