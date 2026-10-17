import type { Migration } from './types';

/**
 * Zakat calculator and tracker (investment gold and bank certificates).
 *
 * Additive only — no existing table or row changes. The zakat section reads
 * the gold and certificate records; it never writes them, and nothing here
 * touches a wallet, an expense or a balance.
 *
 * - zakat_settings: one row per account (the defaults apply until it is
 *   saved): nisab weight and karat, rate, certificate scenario, price side,
 *   nisab mode, inclusions, stale-price threshold, hawl start, and when the
 *   user confirmed reviewing the rules.
 * - zakat_calculations: a saved calculation is a snapshot — the full result
 *   (JSON: assets with their source record ids, prices with date and source,
 *   settings, conditions, warnings) plus its headline figures. Never updated
 *   (no UPDATE grant), so later price or asset changes cannot rewrite it;
 *   deleting one is audited and refused while payments point to it.
 * - zakat_payments: payments the user records by hand. Tracking only: no
 *   wallet movement and no expense is created. A payment may name an expense
 *   already recorded for it (once per expense) so the same money is not
 *   counted twice; deleting that expense keeps the payment and clears the
 *   link (the expense workflow is unchanged).
 */
export const migration: Migration = {
  id: '0057_zakat',
  sql: /* sql */ `
CREATE TABLE zakat_settings (
  id                          INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                     INTEGER      NOT NULL DEFAULT app_user_id() UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  nisab_grams                 NUMERIC(10,3) NOT NULL CHECK (nisab_grams > 0),
  nisab_karat                 SMALLINT     NOT NULL CHECK (nisab_karat IN (18, 21, 22, 24)),
  rate_percent                NUMERIC(7,4) NOT NULL CHECK (rate_percent > 0 AND rate_percent <= 100),
  returns_tenth_rate_percent  NUMERIC(7,4) NOT NULL CHECK (returns_tenth_rate_percent > 0 AND returns_tenth_rate_percent <= 100),
  certificate_scenario        TEXT         NOT NULL CHECK (certificate_scenario IN ('principal_and_period_returns', 'principal_only', 'returns_tenth')),
  price_side                  TEXT         NOT NULL CHECK (price_side IN ('sell', 'buy')),
  nisab_mode                  TEXT         NOT NULL CHECK (nisab_mode IN ('combined', 'separate')),
  include_gold                BOOLEAN      NOT NULL,
  include_certificates        BOOLEAN      NOT NULL,
  stale_price_days            INTEGER      NOT NULL CHECK (stale_price_days BETWEEN 0 AND 365),
  hawl_start_date             DATE,
  rules_reviewed_at           TIMESTAMPTZ,
  rules_review_note           TEXT         CHECK (length(rules_review_note) <= 500),
  created_at                  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_zakat_settings_updated_at BEFORE UPDATE ON zakat_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_zakat_settings_audit AFTER UPDATE OR DELETE ON zakat_settings FOR EACH ROW EXECUTE FUNCTION audit_row_change();

CREATE TABLE zakat_calculations (
  id                 INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  date               DATE          NOT NULL,
  label              TEXT          CHECK (length(label) <= 120),
  notes              TEXT          CHECK (length(notes) <= 1000),
  status             TEXT          NOT NULL CHECK (status IN ('estimate', 'conditions_met', 'needs_review', 'not_due')),
  base               NUMERIC(14,2) NOT NULL,
  estimated_zakat    NUMERIC(14,2) NOT NULL CHECK (estimated_zakat >= 0),
  calculated_amount  NUMERIC(14,2) NOT NULL CHECK (calculated_amount >= 0),
  engine_version     INTEGER       NOT NULL,
  result             JSONB         NOT NULL,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_zakat_calculations_user_id UNIQUE (user_id, id)
);
CREATE INDEX idx_zakat_calculations_user_date ON zakat_calculations (user_id, date DESC, id DESC);
CREATE TRIGGER trg_zakat_calculations_audit AFTER UPDATE OR DELETE ON zakat_calculations FOR EACH ROW EXECUTE FUNCTION audit_row_change();

CREATE TABLE zakat_payments (
  id                      INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                 INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  date                    DATE          NOT NULL,
  amount                  NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  notes                   TEXT          CHECK (length(notes) <= 1000),
  calculation_id          INTEGER,
  expense_transaction_id  INTEGER,
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_zakat_payments_calculation FOREIGN KEY (user_id, calculation_id) REFERENCES zakat_calculations (user_id, id),
  CONSTRAINT fk_zakat_payments_expense FOREIGN KEY (user_id, expense_transaction_id) REFERENCES expense_transactions (user_id, id) ON DELETE SET NULL (expense_transaction_id),
  -- One expense stands for one zakat payment at most.
  CONSTRAINT uq_zakat_payments_expense UNIQUE (user_id, expense_transaction_id)
);
CREATE INDEX idx_zakat_payments_calculation ON zakat_payments (calculation_id) WHERE calculation_id IS NOT NULL;
CREATE TRIGGER trg_zakat_payments_updated_at BEFORE UPDATE ON zakat_payments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_zakat_payments_audit AFTER UPDATE OR DELETE ON zakat_payments FOR EACH ROW EXECUTE FUNCTION audit_row_change();

ALTER TABLE zakat_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE zakat_calculations ENABLE ROW LEVEL SECURITY;
ALTER TABLE zakat_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON zakat_settings USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE POLICY tenant_isolation ON zakat_calculations USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE POLICY tenant_isolation ON zakat_payments USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON zakat_settings TO pfm_app;
-- Snapshots: written once, never edited.
GRANT SELECT, INSERT, DELETE ON zakat_calculations TO pfm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON zakat_payments TO pfm_app;
`,
};
