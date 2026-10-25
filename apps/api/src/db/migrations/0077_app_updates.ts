import type { Migration } from './types';

/**
 * Latest updates (آخر التحديثات): what changed in the app, written by
 * administrators, read by everyone.
 *
 * - app_updates: one row per update — title, a short description, a
 *   category, an optional version — as a draft until published. published_at
 *   is set by the server at the moment of publishing (never typed in); it is
 *   cleared when an update is taken back to draft, so a date shown is always
 *   when the update was actually published. A retried create returns the
 *   first row (request_id), and one title + version is recorded once.
 * - Everyone reads through the app role, and row level security lets that
 *   role see published rows only: a draft never reaches a regular account,
 *   whatever the query. Administrators write through the API's own rights.
 * - settings.updates_seen_at: when the account last opened the page; updates
 *   published after it are "new" (the unread dot). NULL until the first visit.
 *
 * Additive: no existing row changes and nothing is seeded — the list starts
 * empty until an administrator publishes an update.
 */
export const migration: Migration = {
  id: '0077_app_updates',
  sql: /* sql */ `
CREATE TABLE app_updates (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title        TEXT        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  body         TEXT        NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  category     TEXT        NOT NULL CHECK (category IN ('feature', 'improvement', 'fix', 'security', 'financial')),
  version      TEXT        CHECK (version ~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,23}$'),
  status       TEXT        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at TIMESTAMPTZ,
  request_id   UUID        UNIQUE,
  created_by   INTEGER     REFERENCES users (id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_app_updates_published CHECK ((status = 'published') = (published_at IS NOT NULL))
);
CREATE UNIQUE INDEX uq_app_updates_title_version ON app_updates (lower(btrim(title)), coalesce(version, ''));
CREATE INDEX idx_app_updates_published ON app_updates (published_at DESC, id DESC) WHERE status = 'published';
CREATE TRIGGER trg_app_updates_updated_at BEFORE UPDATE ON app_updates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE app_updates ENABLE ROW LEVEL SECURITY;
CREATE POLICY published_only ON app_updates FOR SELECT TO pfm_app USING (status = 'published');
GRANT SELECT ON app_updates TO pfm_app;

ALTER TABLE settings ADD COLUMN updates_seen_at TIMESTAMPTZ;
`,
};
