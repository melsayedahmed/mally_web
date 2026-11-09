import type { Migration } from './types';

/**
 * Transaction colour tags: personal labels on income and expense records,
 * for organising only — never part of a balance, total, budget, report or XP.
 * - transaction_tags: the account's tags (a name, unique per account through
 *   normalize_name like every other name, and a colour from the app's
 *   palette, stored as its key; the list of keys lives in @pfm/shared).
 * - income_transaction_tags / expense_transaction_tags: which record has
 *   which tag. One link table per kind of record so each has a real foreign
 *   key to it (a transfer link table can be added the same way later). The
 *   composite keys (user_id, …) make a link possible only between a tag and a
 *   record of the same account. Deleting a tag removes only its links;
 *   deleting a record removes its links.
 * Row Level Security (tenant_isolation) on the three new tables. No existing
 * table, column, row, policy, grant or trigger changes.
 */
export const migration: Migration = {
  id: '0102_transaction_tags',
  sql: /* sql */ `
CREATE TABLE transaction_tags (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name       TEXT        NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  color      TEXT        NOT NULL CHECK (color ~ '^[a-z]{3,12}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_transaction_tags_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_transaction_tags_name ON transaction_tags (user_id, normalize_name(name));

CREATE TABLE income_transaction_tags (
  user_id        INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  transaction_id INTEGER NOT NULL,
  tag_id         INTEGER NOT NULL,
  PRIMARY KEY (transaction_id, tag_id),
  CONSTRAINT fk_income_transaction_tags_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES income_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_income_transaction_tags_tag FOREIGN KEY (user_id, tag_id) REFERENCES transaction_tags (user_id, id) ON DELETE CASCADE
);
CREATE TABLE expense_transaction_tags (
  user_id        INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  transaction_id INTEGER NOT NULL,
  tag_id         INTEGER NOT NULL,
  PRIMARY KEY (transaction_id, tag_id),
  CONSTRAINT fk_expense_transaction_tags_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES expense_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_expense_transaction_tags_tag FOREIGN KEY (user_id, tag_id) REFERENCES transaction_tags (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_income_transaction_tags_tag ON income_transaction_tags (user_id, tag_id);
CREATE INDEX idx_expense_transaction_tags_tag ON expense_transaction_tags (user_id, tag_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['transaction_tags', 'income_transaction_tags', 'expense_transaction_tags'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
CREATE TRIGGER trg_transaction_tags_updated_at BEFORE UPDATE ON transaction_tags FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON transaction_tags TO pfm_app;
GRANT SELECT, INSERT, DELETE ON income_transaction_tags, expense_transaction_tags TO pfm_app;
`,
};
