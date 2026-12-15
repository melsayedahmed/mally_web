import type { Migration } from './types';

/**
 * Readings to the second, and index readings during the session («تابع اليوم بالثانية»).
 *
 * - investment_prices.price_time: a reading may now carry seconds ("11:02:37"). Only the check that refused
 *   seconds (0100) is dropped; the column stays TIME(0) (whole seconds), and every existing time keeps its value.
 * - market_index_readings: your own readings of an index during a trading session (Cairo time, to the second),
 *   one per index, day and time; the day's value stays in market_index_manual_closes as before. Each account sees
 *   only its own (Row Level Security), and a change or removal is audited like the closes.
 *
 * Additive only: no existing row changes.
 */
export const migration: Migration = {
  id: '0137_reading_seconds',
  sql: /* sql */ `
ALTER TABLE investment_prices DROP CONSTRAINT investment_prices_price_time_check;

CREATE TABLE market_index_readings (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  benchmark    TEXT          NOT NULL CHECK (benchmark ~ '^[A-Z0-9_]{2,30}$'),
  market_date  DATE          NOT NULL,
  reading_time TIME(0)       NOT NULL,
  value        NUMERIC(18,4) NOT NULL CHECK (value > 0),
  entry_method TEXT          NOT NULL DEFAULT 'bulk' CHECK (entry_method IN ('single', 'bulk', 'paste', 'csv')),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_index_readings UNIQUE (user_id, benchmark, market_date, reading_time)
);

ALTER TABLE market_index_readings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON market_index_readings USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_market_index_readings_updated_at BEFORE UPDATE ON market_index_readings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_market_index_readings_audit AFTER UPDATE OR DELETE ON market_index_readings FOR EACH ROW EXECUTE FUNCTION audit_row_change();
GRANT SELECT, INSERT, UPDATE, DELETE ON market_index_readings TO pfm_app;
`,
};
