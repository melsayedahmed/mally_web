import type { Migration } from './types';

/**
 * Index values you enter yourself (EGX30, EGX70 EWI), for when no licensed
 * provider supplies them.
 *
 * - market_index_manual_closes: your current value per index and day
 *   (index points), editable and removable; each account sees only its own.
 * - market_index_manual_updates: every change to it — a value set or
 *   corrected, or a day removed — kept as it was made (append-only), so an
 *   edit never erases what was there before.
 * Kept apart from the provider's closes (market_benchmark_closes), which stay
 * as the provider reported them. Additive: no existing row changes.
 */
export const migration: Migration = {
  id: '0060_market_index_manual_closes',
  sql: /* sql */ `
CREATE TABLE market_index_manual_closes (
  id          INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  benchmark   TEXT          NOT NULL CHECK (benchmark IN ('EGX30', 'EGX70EWI')),
  market_date DATE          NOT NULL,
  close       NUMERIC(18,4) NOT NULL CHECK (close > 0),
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_index_manual_closes_day UNIQUE (user_id, benchmark, market_date)
);

CREATE TABLE market_index_manual_updates (
  id          INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  benchmark   TEXT          NOT NULL CHECK (benchmark IN ('EGX30', 'EGX70EWI')),
  market_date DATE          NOT NULL,
  action      TEXT          NOT NULL CHECK (action IN ('set', 'remove')),
  close       NUMERIC(18,4) CHECK (close > 0),
  recorded_at TIMESTAMPTZ   NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ck_market_index_manual_updates_close CHECK ((action = 'set') = (close IS NOT NULL))
);
CREATE INDEX idx_market_index_manual_updates_day ON market_index_manual_updates (user_id, benchmark, market_date, recorded_at);

ALTER TABLE market_index_manual_closes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON market_index_manual_closes USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_market_index_manual_closes_updated_at BEFORE UPDATE ON market_index_manual_closes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_market_index_manual_closes_audit AFTER UPDATE OR DELETE ON market_index_manual_closes FOR EACH ROW EXECUTE FUNCTION audit_row_change();
GRANT SELECT, INSERT, UPDATE, DELETE ON market_index_manual_closes TO pfm_app;

ALTER TABLE market_index_manual_updates ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON market_index_manual_updates USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- History: written once, never edited or deleted one by one.
GRANT SELECT, INSERT ON market_index_manual_updates TO pfm_app;
`,
};
