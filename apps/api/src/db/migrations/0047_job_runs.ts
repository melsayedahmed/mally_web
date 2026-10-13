import type { Migration } from './types';

/**
 * Operational record of the scheduled jobs (additive only).
 *
 * job_runs: one row per run of a scheduled job (today only 'daily', the
 * Vercel Cron job). A run starts as 'running' and ends 'ok', 'partial' (some
 * steps failed, the rest completed) or 'failed' (the run stopped). steps maps
 * each step to 'ok' | 'failed' | 'skipped' — names only, never error text,
 * user ids or amounts. Platform-level and read by the admin dashboard through
 * the API's own rights; the app role gets no access.
 */
export const migration: Migration = {
  id: '0047_job_runs',
  sql: /* sql */ `
CREATE TABLE job_runs (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job         TEXT        NOT NULL CHECK (job ~ '^[a-z_]{1,40}$'),
  status      TEXT        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'partial', 'failed')),
  steps       JSONB       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(steps) = 'object'),
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  CONSTRAINT chk_job_runs_finished CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX idx_job_runs_latest ON job_runs (job, started_at DESC);
`,
};
