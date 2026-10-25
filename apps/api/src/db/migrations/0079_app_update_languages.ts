import type { Migration } from './types';

/**
 * Latest updates in the reader's language: an English and an Arabic title
 * and description on each update. The page shows the one in the app's
 * language; a missing one falls back to the other language, then to
 * title/body (the text as first written, kept as it is).
 *
 * Additive: existing updates keep title/body unchanged and get no
 * translations (they show their original text in both languages); nothing
 * is backfilled.
 */
export const migration: Migration = {
  id: '0079_app_update_languages',
  sql: /* sql */ `
ALTER TABLE app_updates
  ADD COLUMN title_en TEXT CHECK (length(btrim(title_en)) BETWEEN 1 AND 120),
  ADD COLUMN body_en  TEXT CHECK (length(btrim(body_en)) BETWEEN 1 AND 1000),
  ADD COLUMN title_ar TEXT CHECK (length(btrim(title_ar)) BETWEEN 1 AND 120),
  ADD COLUMN body_ar  TEXT CHECK (length(btrim(body_ar)) BETWEEN 1 AND 1000);
`,
};
