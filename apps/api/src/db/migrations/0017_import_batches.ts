import type { Migration } from './types';

/** Tables an import can create rows in. */
const IMPORTABLE_TABLES = [
  'income_transactions',
  'expense_transactions',
  'wallet_transfers',
  'gold_transactions',
  'bank_certificates',
  'wallets',
  'expense_categories',
  'income_sources',
];

/**
 * Import history and undo.
 *
 * - import_batches: one row per committed import (per user, Row Level
 *   Security like all user data): file name/type/size/SHA-256, the dataset,
 *   row counts, status and the per-row error report. Users read their own
 *   history, write new rows (and their outcome) and mark a batch undone;
 *   they never delete it.
 * - import_batch_id on every table an import can create rows in. Its default
 *   reads the transaction-local setting app.import_batch_id, which the API
 *   sets only while an import runs — so every row created by the import
 *   (through the regular services as well as bulk inserts) is tagged, and
 *   nothing else ever is. Undo deletes exactly the rows of that batch; rows
 *   that existed before the import have no batch id and are never touched.
 *
 * Existing rows are not modified: ADD COLUMN with a NULL default does not
 * rewrite rows or fire the audit triggers.
 */
export const migration: Migration = {
  id: '0017_import_batches',
  sql: /* sql */ `
CREATE TABLE import_batches (
  id             INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  dataset        TEXT        NOT NULL CHECK (dataset ~ '^[a-z_]{1,30}$'),
  file_name      TEXT        NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  file_type      TEXT        NOT NULL CHECK (file_type IN ('xlsx', 'xls', 'csv')),
  file_size      INTEGER     NOT NULL CHECK (file_size >= 0),
  file_hash      TEXT        NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  sheet_name     TEXT,
  rows_total     INTEGER     NOT NULL CHECK (rows_total >= 0),
  rows_imported  INTEGER     NOT NULL CHECK (rows_imported >= 0),
  rows_skipped   INTEGER     NOT NULL CHECK (rows_skipped >= 0),
  rows_failed    INTEGER     NOT NULL CHECK (rows_failed >= 0),
  status         TEXT        NOT NULL CHECK (status IN ('completed', 'partial', 'failed', 'undone')),
  options        JSONB       NOT NULL DEFAULT '{}',
  error_rows     JSONB       NOT NULL DEFAULT '[]',
  error_message  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  undone_at      TIMESTAMPTZ,
  CONSTRAINT uq_import_batches_user_id UNIQUE (user_id, id)
);
CREATE INDEX idx_import_batches_user_created ON import_batches (user_id, created_at DESC, id DESC);
CREATE INDEX idx_import_batches_user_hash ON import_batches (user_id, file_hash);
ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_batches USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON import_batches TO pfm_app;
-- The import fills in its outcome; undo marks the batch undone.
GRANT UPDATE (rows_imported, rows_failed, status, error_rows, error_message, undone_at) ON import_batches TO pfm_app;

-- The batch an import is writing (transaction-local; NULL outside an import).
CREATE FUNCTION app_import_batch_id() RETURNS INTEGER
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.import_batch_id', true), '')::integer
$$;
GRANT EXECUTE ON FUNCTION app_import_batch_id() TO pfm_app;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[${IMPORTABLE_TABLES.map((t) => `'${t}'`).join(', ')}] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN import_batch_id INTEGER', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN import_batch_id SET DEFAULT app_import_batch_id()', t);
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (user_id, import_batch_id) REFERENCES import_batches (user_id, id)',
      t, 'fk_' || t || '_import_batch');
    EXECUTE format('CREATE INDEX %I ON %I (user_id, import_batch_id) WHERE import_batch_id IS NOT NULL', 'idx_' || t || '_import_batch', t);
  END LOOP;
END
$$;
`,
};
