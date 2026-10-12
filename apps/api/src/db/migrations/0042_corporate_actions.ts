import type { Migration } from './types';

/**
 * Corporate actions (additive only: no existing row is changed).
 *
 * - investment_corporate_actions: bonus shares, splits / reverse splits,
 *   rights issues and spin-offs of a stock in one of the user's portfolios.
 *   Status announced → applied (bonus / split / spin-off: the holdings change
 *   from the effective date, through the engine replay) or cancelled (no
 *   effect, kept with the reason). Rights are never "applied": an exercise is
 *   a buy transaction at the subscription price (exercise_transaction_id),
 *   recorded only when the user confirms the payment. A spin-off's cost
 *   allocation may stay unknown (NULL = pending). The ratios, dates and
 *   fraction treatment are what the user enters (or, later, a verified
 *   provider): source, source_reference and verification say which.
 *   One live action per stock, type and effective date; request_id makes a
 *   retried request return the first record. Changes are kept in audit_log.
 * - investment_dividends: record date, source / verification, and a
 *   "cancelled" status (with time and reason) for a withdrawn dividend; the
 *   one-record-per-dividend rule now ignores cancelled records.
 */
export const migration: Migration = {
  id: '0042_corporate_actions',
  sql: /* sql */ `
CREATE TABLE investment_corporate_actions (
  id                      INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                 INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id            INTEGER       NOT NULL,
  asset_id                INTEGER       NOT NULL,
  action_type             TEXT          NOT NULL CHECK (action_type IN ('bonus', 'split', 'rights', 'spinoff')),
  status                  TEXT          NOT NULL DEFAULT 'announced' CHECK (status IN ('announced', 'applied', 'cancelled')),
  announcement_date       DATE,
  ex_date                 DATE,
  record_date             DATE,
  effective_date          DATE,
  ratio_new               NUMERIC(20,6) NOT NULL CHECK (ratio_new > 0),
  ratio_base              NUMERIC(20,6) NOT NULL CHECK (ratio_base > 0),
  eligible_quantity       NUMERIC(18,4) CHECK (eligible_quantity > 0),
  fraction_treatment      TEXT          NOT NULL DEFAULT 'round_down' CHECK (fraction_treatment IN ('round_down', 'cash_in_lieu', 'keep')),
  cash_in_lieu            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (cash_in_lieu >= 0),
  target_asset_id         INTEGER,
  allocation_percent      NUMERIC(7,4)  CHECK (allocation_percent > 0 AND allocation_percent < 100),
  subscription_price      NUMERIC(18,4) CHECK (subscription_price > 0),
  subscription_start      DATE,
  subscription_end        DATE,
  exercise_transaction_id INTEGER,
  exercised_quantity      NUMERIC(18,4) CHECK (exercised_quantity > 0),
  source                  TEXT          NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'provider')),
  source_reference        TEXT          CHECK (length(source_reference) <= 300),
  verification            TEXT          NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'user_verified', 'provider_verified')),
  notes                   TEXT          CHECK (length(notes) <= 500),
  request_id              UUID,
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  applied_at              TIMESTAMPTZ,
  cancelled_at            TIMESTAMPTZ,
  cancel_reason           TEXT          CHECK (length(cancel_reason) <= 300),
  CONSTRAINT uq_investment_corporate_actions_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_corporate_actions_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_corporate_actions_asset FOREIGN KEY (user_id, portfolio_id, asset_id) REFERENCES investment_assets (user_id, portfolio_id, id),
  CONSTRAINT fk_investment_corporate_actions_target FOREIGN KEY (user_id, portfolio_id, target_asset_id) REFERENCES investment_assets (user_id, portfolio_id, id),
  CONSTRAINT fk_investment_corporate_actions_exercise FOREIGN KEY (user_id, exercise_transaction_id) REFERENCES investment_transactions (user_id, id),
  CONSTRAINT ck_investment_corporate_actions_shape CHECK (
    (action_type = 'split' AND ratio_new <> ratio_base AND effective_date IS NOT NULL AND target_asset_id IS NULL AND subscription_price IS NULL)
    OR (action_type = 'bonus' AND eligible_quantity IS NOT NULL AND effective_date IS NOT NULL AND target_asset_id IS NULL AND subscription_price IS NULL)
    OR (action_type = 'spinoff' AND eligible_quantity IS NOT NULL AND effective_date IS NOT NULL AND target_asset_id IS NOT NULL AND target_asset_id <> asset_id AND subscription_price IS NULL)
    OR (action_type = 'rights' AND eligible_quantity IS NOT NULL AND subscription_price IS NOT NULL AND target_asset_id IS NULL AND cash_in_lieu = 0 AND fraction_treatment <> 'cash_in_lieu')
  ),
  CONSTRAINT ck_investment_corporate_actions_rights_status CHECK (action_type <> 'rights' OR status <> 'applied'),
  CONSTRAINT ck_investment_corporate_actions_exercise CHECK ((exercise_transaction_id IS NULL) = (exercised_quantity IS NULL) AND (exercise_transaction_id IS NULL OR action_type = 'rights')),
  CONSTRAINT ck_investment_corporate_actions_applied CHECK ((status = 'applied') = (applied_at IS NOT NULL) OR status = 'cancelled'),
  CONSTRAINT ck_investment_corporate_actions_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT ck_investment_corporate_actions_dates CHECK (subscription_start IS NULL OR subscription_end IS NULL OR subscription_start <= subscription_end)
);
CREATE INDEX idx_investment_corporate_actions_portfolio ON investment_corporate_actions (portfolio_id, effective_date);
CREATE INDEX idx_investment_corporate_actions_asset ON investment_corporate_actions (asset_id);
CREATE INDEX idx_investment_corporate_actions_target ON investment_corporate_actions (target_asset_id) WHERE target_asset_id IS NOT NULL;
-- One live action per stock, type and date; one exercise per transaction; one record per request.
CREATE UNIQUE INDEX uq_investment_corporate_actions_same ON investment_corporate_actions (asset_id, action_type, COALESCE(effective_date, subscription_end, ex_date, record_date)) WHERE status <> 'cancelled';
CREATE UNIQUE INDEX uq_investment_corporate_actions_exercise ON investment_corporate_actions (exercise_transaction_id) WHERE exercise_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_corporate_actions_request ON investment_corporate_actions (user_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE investment_corporate_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON investment_corporate_actions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_corporate_actions TO pfm_app;
CREATE TRIGGER trg_investment_corporate_actions_updated_at BEFORE UPDATE ON investment_corporate_actions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_corporate_actions_audit AFTER UPDATE OR DELETE ON investment_corporate_actions FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- Cash dividends: record date, source / verification, cancellation.
ALTER TABLE investment_dividends DROP CONSTRAINT investment_dividends_status_check;
ALTER TABLE investment_dividends ADD CONSTRAINT investment_dividends_status_check CHECK (status IN ('expected', 'announced', 'confirmed', 'received', 'cancelled'));
ALTER TABLE investment_dividends
  ADD COLUMN record_date      DATE,
  ADD COLUMN source           TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'provider')),
  ADD COLUMN source_reference TEXT CHECK (length(source_reference) <= 300),
  ADD COLUMN verification     TEXT NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'user_verified', 'provider_verified')),
  ADD COLUMN cancelled_at     TIMESTAMPTZ,
  ADD COLUMN cancel_reason    TEXT CHECK (length(cancel_reason) <= 300),
  ADD CONSTRAINT ck_investment_dividends_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  ADD CONSTRAINT ck_investment_dividends_record_date CHECK (record_date IS NULL OR ex_date IS NULL OR record_date >= ex_date);
DROP INDEX uq_investment_dividends_same;
CREATE UNIQUE INDEX uq_investment_dividends_same ON investment_dividends (asset_id, payment_date, per_share) WHERE status <> 'cancelled';
CREATE TRIGGER trg_investment_dividends_audit AFTER UPDATE OR DELETE ON investment_dividends FOR EACH ROW EXECUTE FUNCTION audit_row_change();
`,
};
