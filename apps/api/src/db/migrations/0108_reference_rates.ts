import type { Migration } from './types';

/**
 * EGX upgrade, phase 2 (performance). Additive only: one new table, nothing else changes.
 *
 * - market_reference_rates: the Egyptian benchmarks a portfolio is compared with, entered by you (one value per series
 *   and day): treasury-bill yields, bank certificate and CBE rates (annual %), and inflation (annual %, or the CPI
 *   level). The list of series lives in the shared code; values are never filled in or invented.
 * Dollar returns use the exchange rates you already record (exchange_rates).
 */
export const migration: Migration = {
  id: '0108_reference_rates',
  sql: /* sql */ `
CREATE TABLE market_reference_rates (
  id         INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  series     TEXT          NOT NULL CHECK (series ~ '^[a-z0-9_]{2,40}$'),
  obs_date   DATE          NOT NULL,
  value      NUMERIC(14,6) NOT NULL CHECK (value > -100 AND value < 1000000),
  note       TEXT          CHECK (length(note) <= 300),
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_reference_rates_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_market_reference_rates_day UNIQUE (user_id, series, obs_date)
);
CREATE INDEX idx_market_reference_rates_series ON market_reference_rates (user_id, series, obs_date);

ALTER TABLE market_reference_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON market_reference_rates USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_market_reference_rates_updated_at BEFORE UPDATE ON market_reference_rates FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_market_reference_rates_audit AFTER UPDATE OR DELETE ON market_reference_rates FOR EACH ROW EXECUTE FUNCTION audit_row_change();
GRANT SELECT, INSERT, UPDATE, DELETE ON market_reference_rates TO pfm_app;
`,
};
