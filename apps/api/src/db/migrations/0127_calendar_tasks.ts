import type { Migration } from './types';

/**
 * Calendar tasks («المهام»: packages/shared/src/tasks.ts) — calls, meetings, project follow-ups, personal errands,
 * payments to make — shown in the financial calendar beside the money events.
 *
 * - calendar_tasks: one row per task (one per occurrence for a recurring one). Title, optional description, date,
 *   optional time (the app timezone's wall clock) and deadline (on or after the date), category, priority, status
 *   (with when it was completed / cancelled), recurrence (none / daily / weekly / monthly, optionally until a date)
 *   with series_id (the series' first occurrence) and series_start (the date the series is counted from), an
 *   optional link to one of the account's records (association, debt, credit card, certificate, asset — checked by
 *   the API under the account's own row-level security), and whether to remind.
 * - One occurrence per series and date (a retried "complete" never creates the next one twice).
 * - Row-level security like every user table (tenant_isolation, user_id = app_user_id()); the API role may
 *   read, add, change and delete its own rows; changes and deletions are audited; updated_at is kept.
 *
 * A new table only: no existing row, amount, balance or report changes.
 */
export const migration: Migration = {
  id: '0127_calendar_tasks',
  sql: /* sql */ `
CREATE TABLE calendar_tasks (
  id               INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  title            TEXT          NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  description      TEXT          CHECK (char_length(description) <= 2000),
  date             DATE          NOT NULL,
  time             TIME(0),
  deadline         DATE          CHECK (deadline >= date),
  category         TEXT          NOT NULL DEFAULT 'other' CHECK (category IN ('call', 'meeting', 'follow_up', 'personal', 'payment', 'errand', 'other')),
  priority         TEXT          NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  status           TEXT          NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'completed', 'cancelled')),
  completed_at     TIMESTAMPTZ,
  cancelled_at     TIMESTAMPTZ,
  recurrence       TEXT          NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none', 'daily', 'weekly', 'monthly')),
  recurrence_until DATE,
  series_id        INTEGER,
  series_start     DATE          NOT NULL,
  link_type        TEXT          CHECK (link_type IN ('association', 'debt', 'card', 'certificate', 'asset')),
  link_id          INTEGER       CHECK (link_id > 0),
  remind           BOOLEAN       NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT ck_calendar_tasks_status_times CHECK ((status = 'completed') = (completed_at IS NOT NULL) AND (status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT ck_calendar_tasks_until CHECK (recurrence_until IS NULL OR (recurrence <> 'none' AND recurrence_until >= date)),
  CONSTRAINT ck_calendar_tasks_series CHECK (series_start <= date),
  CONSTRAINT ck_calendar_tasks_link CHECK ((link_type IS NULL) = (link_id IS NULL)),
  CONSTRAINT uq_calendar_tasks_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_calendar_tasks_series FOREIGN KEY (user_id, series_id) REFERENCES calendar_tasks (user_id, id) ON DELETE SET NULL (series_id)
);
CREATE UNIQUE INDEX uq_calendar_tasks_occurrence ON calendar_tasks (user_id, series_id, date) WHERE series_id IS NOT NULL;
CREATE INDEX idx_calendar_tasks_user_date ON calendar_tasks (user_id, date);
CREATE INDEX idx_calendar_tasks_open ON calendar_tasks (user_id, date) WHERE status IN ('not_started', 'in_progress');

ALTER TABLE calendar_tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON calendar_tasks USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_calendar_tasks_audit AFTER UPDATE OR DELETE ON calendar_tasks FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_calendar_tasks_updated_at BEFORE UPDATE ON calendar_tasks FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_tasks TO pfm_app;
`,
};
