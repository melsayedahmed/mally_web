import type { Migration } from './types';

/**
 * Freelance management: clients, projects with their own stages, payment
 * obligations (what a client is expected to pay) and receipts (what was
 * actually collected).
 *
 * - freelance_tags + freelance_client_tags / freelance_project_tags: reusable
 *   tags (one row per tag, linked to clients and projects).
 * - freelance_clients, freelance_projects: archived, never deleted (their
 *   financial history stays). A project's status (lead … cancelled) never
 *   decides its payments.
 * - freelance_stages: each project's own stages, ordered by position; a stage
 *   may be linked to obligations but never moves money.
 * - freelance_obligations: an expected amount with a due date. Its status is
 *   derived (scheduled / due / partially paid / paid / overdue) from its
 *   amount, its valid receipts and the date; only cancellation is stored.
 * - freelance_receipts: an actual collection, of an obligation or standalone
 *   (an advance on the project). method 'no_wallet' — collected, no wallet or
 *   income touched; method 'wallet' — one income transaction in the chosen
 *   wallet (the existing income ledger: wallet balance and income reports),
 *   linked one-to-one. A reversal keeps the receipt (reversed_at + reason;
 *   the wallet receipt's income is removed, its id kept). request_id makes a
 *   retried submission return the first receipt.
 * - freelance_events: each project's activity history.
 * Additive: no existing table or row changes.
 */
export const migration: Migration = {
  id: '0065_freelance',
  sql: /* sql */ `
CREATE TABLE freelance_tags (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name       TEXT        NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  color      TEXT        CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_freelance_tags_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_freelance_tags_name ON freelance_tags (user_id, normalize_name(name));

CREATE TABLE freelance_clients (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT        NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  company     TEXT        CHECK (char_length(company) <= 120),
  email       TEXT        CHECK (char_length(email) <= 254),
  phone       TEXT        CHECK (char_length(phone) <= 30),
  notes       TEXT        CHECK (char_length(notes) <= 2000),
  archived_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_freelance_clients_user_id UNIQUE (user_id, id)
);
CREATE INDEX idx_freelance_clients_user ON freelance_clients (user_id, archived_at);

CREATE TABLE freelance_projects (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  client_id    INTEGER       NOT NULL,
  name         TEXT          NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 150),
  description  TEXT          CHECK (char_length(description) <= 2000),
  service_type TEXT          CHECK (char_length(service_type) <= 80),
  agreed_amount NUMERIC(14,2) NOT NULL CHECK (agreed_amount >= 0),
  currency     TEXT          NOT NULL DEFAULT 'EGP' CHECK (currency = 'EGP'),
  status       TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('lead', 'quoted', 'active', 'on_hold', 'completed', 'cancelled')),
  priority     TEXT          NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  start_date   DATE,
  deadline     DATE,
  notes        TEXT          CHECK (char_length(notes) <= 4000),
  archived_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_freelance_projects_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_freelance_projects_client FOREIGN KEY (user_id, client_id) REFERENCES freelance_clients (user_id, id),
  CONSTRAINT chk_freelance_projects_dates CHECK (deadline IS NULL OR start_date IS NULL OR deadline >= start_date)
);
CREATE INDEX idx_freelance_projects_client ON freelance_projects (client_id);
CREATE INDEX idx_freelance_projects_user ON freelance_projects (user_id, archived_at, status);

CREATE TABLE freelance_client_tags (
  user_id   INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  tag_id    INTEGER NOT NULL,
  PRIMARY KEY (client_id, tag_id),
  CONSTRAINT fk_freelance_client_tags_client FOREIGN KEY (user_id, client_id) REFERENCES freelance_clients (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_freelance_client_tags_tag FOREIGN KEY (user_id, tag_id) REFERENCES freelance_tags (user_id, id) ON DELETE CASCADE
);
CREATE TABLE freelance_project_tags (
  user_id    INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL,
  tag_id     INTEGER NOT NULL,
  PRIMARY KEY (project_id, tag_id),
  CONSTRAINT fk_freelance_project_tags_project FOREIGN KEY (user_id, project_id) REFERENCES freelance_projects (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_freelance_project_tags_tag FOREIGN KEY (user_id, tag_id) REFERENCES freelance_tags (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_freelance_client_tags_tag ON freelance_client_tags (tag_id);
CREATE INDEX idx_freelance_project_tags_tag ON freelance_project_tags (tag_id);

CREATE TABLE freelance_stages (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  project_id   INTEGER     NOT NULL,
  name         TEXT        NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description  TEXT        CHECK (char_length(description) <= 2000),
  position     INTEGER     NOT NULL CHECK (position >= 1),
  status       TEXT        NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'review', 'changes_requested', 'done', 'cancelled')),
  start_date   DATE,
  due_date     DATE,
  completed_at DATE,
  notes        TEXT        CHECK (char_length(notes) <= 2000),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_freelance_stages_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_freelance_stages_project FOREIGN KEY (user_id, project_id) REFERENCES freelance_projects (user_id, id),
  CONSTRAINT chk_freelance_stages_dates CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date)
);
CREATE INDEX idx_freelance_stages_project ON freelance_stages (project_id, position);

CREATE TABLE freelance_obligations (
  id            INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  project_id    INTEGER       NOT NULL,
  stage_id      INTEGER,
  description   TEXT          NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 200),
  amount        NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency      TEXT          NOT NULL DEFAULT 'EGP' CHECK (currency = 'EGP'),
  due_date      DATE          NOT NULL,
  notes         TEXT          CHECK (char_length(notes) <= 2000),
  cancelled_at  TIMESTAMPTZ,
  cancel_reason TEXT          CHECK (char_length(cancel_reason) <= 300),
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_freelance_obligations_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_freelance_obligations_project FOREIGN KEY (user_id, project_id) REFERENCES freelance_projects (user_id, id),
  CONSTRAINT fk_freelance_obligations_stage FOREIGN KEY (user_id, stage_id) REFERENCES freelance_stages (user_id, id),
  CONSTRAINT chk_freelance_obligations_cancel CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX idx_freelance_obligations_project ON freelance_obligations (project_id);
CREATE INDEX idx_freelance_obligations_due ON freelance_obligations (user_id, due_date) WHERE cancelled_at IS NULL;

CREATE TABLE freelance_receipts (
  id                    INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id               INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  project_id            INTEGER       NOT NULL,
  obligation_id         INTEGER,
  amount                NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency              TEXT          NOT NULL DEFAULT 'EGP' CHECK (currency = 'EGP'),
  date                  DATE          NOT NULL,
  method                TEXT          NOT NULL CHECK (method IN ('wallet', 'no_wallet')),
  wallet_id             INTEGER,
  income_source_id      INTEGER,
  income_transaction_id INTEGER       UNIQUE,
  notes                 TEXT          CHECK (char_length(notes) <= 1000),
  request_id            UUID,
  reversed_at           TIMESTAMPTZ,
  reversal_reason       TEXT          CHECK (char_length(reversal_reason) <= 300),
  reversed_income_transaction_id INTEGER,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_freelance_receipts_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_freelance_receipts_project FOREIGN KEY (user_id, project_id) REFERENCES freelance_projects (user_id, id),
  CONSTRAINT fk_freelance_receipts_obligation FOREIGN KEY (user_id, obligation_id) REFERENCES freelance_obligations (user_id, id),
  CONSTRAINT fk_freelance_receipts_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_freelance_receipts_income_source FOREIGN KEY (user_id, income_source_id) REFERENCES income_sources (user_id, id),
  -- The income it created (wallet receipts): never deleted from under the receipt.
  CONSTRAINT fk_freelance_receipts_income FOREIGN KEY (user_id, income_transaction_id) REFERENCES income_transactions (user_id, id),
  CONSTRAINT chk_freelance_receipts_reversal CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL)),
  -- No wallet: no wallet, no income — ever. Wallet: a wallet and a source; its income while valid, none once reversed.
  CONSTRAINT chk_freelance_receipts_method CHECK (
    (method = 'no_wallet' AND wallet_id IS NULL AND income_source_id IS NULL AND income_transaction_id IS NULL AND reversed_income_transaction_id IS NULL)
    OR (method = 'wallet' AND wallet_id IS NOT NULL AND income_source_id IS NOT NULL
        AND ((reversed_at IS NULL AND income_transaction_id IS NOT NULL) OR (reversed_at IS NOT NULL AND income_transaction_id IS NULL)))
  )
);
CREATE INDEX idx_freelance_receipts_project ON freelance_receipts (project_id);
CREATE INDEX idx_freelance_receipts_obligation ON freelance_receipts (obligation_id);
CREATE UNIQUE INDEX uq_freelance_receipts_request ON freelance_receipts (user_id, request_id) WHERE request_id IS NOT NULL;

-- A receipt is a record of money: only its reversal may change it, once.
CREATE FUNCTION freelance_receipts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'a reversed receipt cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount <> OLD.amount OR NEW.date <> OLD.date OR NEW.method <> OLD.method OR NEW.project_id <> OLD.project_id
     OR NEW.obligation_id IS DISTINCT FROM OLD.obligation_id OR NEW.wallet_id IS DISTINCT FROM OLD.wallet_id THEN
    RAISE EXCEPTION 'a receipt is reversed, never edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_freelance_receipts_guard BEFORE UPDATE ON freelance_receipts FOR EACH ROW EXECUTE FUNCTION freelance_receipts_guard();

CREATE TABLE freelance_events (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  project_id INTEGER     NOT NULL,
  kind       TEXT        NOT NULL CHECK (kind IN ('created', 'edited', 'status_changed', 'archived', 'restored', 'stage_added', 'stage_edited', 'stage_status', 'stages_reordered', 'obligation_added', 'obligation_edited', 'obligation_cancelled', 'obligation_reopened', 'receipt_recorded', 'receipt_reversed')),
  detail     JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_freelance_events_project FOREIGN KEY (user_id, project_id) REFERENCES freelance_projects (user_id, id)
);
CREATE INDEX idx_freelance_events_project ON freelance_events (project_id, id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['freelance_tags', 'freelance_clients', 'freelance_projects', 'freelance_client_tags', 'freelance_project_tags', 'freelance_stages', 'freelance_obligations', 'freelance_receipts', 'freelance_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['freelance_tags', 'freelance_clients', 'freelance_projects', 'freelance_stages', 'freelance_obligations'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_updated_at BEFORE UPDATE ON %1$I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['freelance_tags', 'freelance_clients', 'freelance_projects', 'freelance_stages', 'freelance_obligations', 'freelance_receipts'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_audit AFTER UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
  END LOOP;
END $$;

-- Tags may be deleted (only their links go with them); clients, projects,
-- stages and obligations are archived / cancelled, never deleted; receipts and
-- events are history (a receipt only takes its reversal).
GRANT SELECT, INSERT, UPDATE, DELETE ON freelance_tags TO pfm_app;
GRANT SELECT, INSERT, DELETE ON freelance_client_tags, freelance_project_tags TO pfm_app;
GRANT SELECT, INSERT, UPDATE ON freelance_clients, freelance_projects, freelance_stages, freelance_obligations TO pfm_app;
GRANT SELECT, INSERT ON freelance_receipts, freelance_events TO pfm_app;
GRANT UPDATE (income_transaction_id, reversed_at, reversal_reason, reversed_income_transaction_id) ON freelance_receipts TO pfm_app;
`,
};
