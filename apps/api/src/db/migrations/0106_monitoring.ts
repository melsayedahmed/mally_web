import type { Migration } from './types';

/**
 * System monitoring (the admin status page).
 *
 * - monitoring_settings: one row, the alert thresholds administrators change
 *   ({} = every default from packages/shared/src/admin/monitoring.ts).
 * - monitoring_samples: readings the API stores every few minutes (database
 *   counters; later request counts), kept 30 days by the API itself, for the
 *   page's history. Counts and timings only: no user, no query text, no
 *   financial value.
 *
 * Platform tables: no row level security and no grant to the app role
 * (pfm_app), like job_runs; only the API's own login reads and writes them.
 * Additive: no existing table or row changes.
 */
export const migration: Migration = {
  id: '0106_monitoring',
  sql: /* sql */ `
CREATE TABLE monitoring_settings (
  id          BOOLEAN     PRIMARY KEY DEFAULT true CHECK (id),
  thresholds  JSONB       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(thresholds) = 'object'),
  updated_by  INTEGER     REFERENCES users (id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO monitoring_settings DEFAULT VALUES;
CREATE TRIGGER trg_monitoring_settings_updated_at BEFORE UPDATE ON monitoring_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE monitoring_samples (
  id        BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind      TEXT        NOT NULL CHECK (kind IN ('database', 'application')),
  taken_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  data      JSONB       NOT NULL CHECK (jsonb_typeof(data) = 'object')
);
CREATE INDEX idx_monitoring_samples_kind_time ON monitoring_samples (kind, taken_at DESC);
`,
};
