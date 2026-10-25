import type { Migration } from './types';

/**
 * Automatic release notes for Latest updates (آخر التحديثات).
 *
 * - app_releases: one row per production deployment that actually ran — its
 *   commit, a version (date + short commit) and when it was deployed. A
 *   commit is recorded once, so a retried start-up, a second instance or a
 *   redeploy of the same commit never repeats its notes.
 * - app_updates.release_id: the release an update was generated from (NULL
 *   for updates written by hand). Generated updates are ordinary published
 *   updates, so administrators can still edit them or take them back to draft.
 *
 * Additive: existing updates keep their text, status and publication time;
 * nothing is seeded. Platform data, like app_updates: the app role has no
 * access to app_releases at all.
 */
export const migration: Migration = {
  id: '0078_app_releases',
  sql: /* sql */ `
CREATE TABLE app_releases (
  id            INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  commit_sha    TEXT        NOT NULL UNIQUE CHECK (commit_sha ~ '^[0-9a-f]{7,40}$'),
  version       TEXT        NOT NULL CHECK (version ~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,23}$'),
  deployment_id TEXT,
  deployed_at   TIMESTAMPTZ NOT NULL,
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_app_releases_deployed ON app_releases (deployed_at DESC);

ALTER TABLE app_updates ADD COLUMN release_id INTEGER REFERENCES app_releases (id) ON DELETE SET NULL;
`,
};
