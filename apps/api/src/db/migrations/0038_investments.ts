import type { Migration } from './types';

/**
 * EGX stock portfolios (no existing data changes).
 *
 * Market data (shared, not user data — prices of listed securities):
 * - market_securities: the verified symbol list of the configured provider
 *   (never typed in by users); empty when no provider is configured.
 * - market_quotes: provider prices with provenance (provider, data type,
 *   market date, retrieval time); one per security, provider and market date.
 *   A failed refresh writes nothing, so the last valid quote stays.
 * - market_data_runs: refresh outcomes (status and a key-free message).
 *   The app role may only read these three tables; the server's scheduled
 *   job writes them.
 *
 * User data (Row Level Security, same-user composite keys):
 * - investment_portfolios: funding mode (standalone by default: no wallet is
 *   ever touched; linked: deposits / withdrawals may name a wallet) and
 *   valuation mode (holdings × prices, or manual valuations).
 * - investment_assets: what the portfolio holds — a name, an optional ticker,
 *   optionally a catalogue security, and which price values it.
 * - investment_transactions: deposits, withdrawals, buys, sells, dividends,
 *   fees and taxes. Quantities and cost basis are derived from them, never
 *   stored. They are never edited: a mistake is reversed (kept, with the
 *   reason) and optionally replaced by a correction that points at it.
 *   gross and net follow fixed rules checked here. request_id makes a retried
 *   request return the first record.
 * - investment_prices: manual prices per asset and date.
 * - investment_valuations: manual portfolio valuations per date.
 *   Price and valuation changes are kept in audit_log.
 *
 * wallet_movements gains two kinds, only for linked deposits / withdrawals
 * that name a wallet and are not reversed: investment_funding (out of the
 * wallet) and investment_return (into it). Nothing else in this module
 * reaches a wallet, income or expenses.
 */
export const migration: Migration = {
  id: '0038_investments',
  sql: /* sql */ `
CREATE TABLE market_securities (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange     TEXT        NOT NULL DEFAULT 'EGX' CHECK (exchange = 'EGX'),
  symbol       TEXT        NOT NULL CHECK (symbol ~ '^[A-Z0-9.]{1,20}$'),
  name_en      TEXT        CHECK (length(name_en) <= 200),
  name_ar      TEXT        CHECK (length(name_ar) <= 200),
  isin         TEXT        CHECK (isin ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'),
  currency     TEXT        NOT NULL DEFAULT 'EGP' CHECK (currency ~ '^[A-Z]{3}$'),
  provider     TEXT        NOT NULL CHECK (provider ~ '^[a-z0-9_]{1,30}$'),
  active       BOOLEAN     NOT NULL DEFAULT true,
  verified_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_securities_symbol UNIQUE (exchange, symbol)
);
CREATE INDEX idx_market_securities_names ON market_securities (lower(coalesce(name_en, '')), lower(coalesce(name_ar, '')));

CREATE TABLE market_quotes (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  security_id  INTEGER       NOT NULL REFERENCES market_securities (id) ON DELETE CASCADE,
  provider     TEXT          NOT NULL CHECK (provider ~ '^[a-z0-9_]{1,30}$'),
  data_type    TEXT          NOT NULL CHECK (data_type IN ('real_time', 'delayed', 'end_of_day')),
  price        NUMERIC(18,4) NOT NULL CHECK (price > 0),
  currency     TEXT          NOT NULL DEFAULT 'EGP' CHECK (currency ~ '^[A-Z]{3}$'),
  market_date  DATE          NOT NULL,
  market_time  TIMESTAMPTZ,
  retrieved_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  metadata     JSONB         NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT uq_market_quotes_day UNIQUE (security_id, provider, market_date)
);
CREATE INDEX idx_market_quotes_latest ON market_quotes (security_id, market_date DESC);

CREATE TABLE market_data_runs (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider     TEXT        NOT NULL CHECK (provider ~ '^[a-z0-9_]{1,30}$'),
  kind         TEXT        NOT NULL CHECK (kind IN ('symbols', 'quotes')),
  status       TEXT        NOT NULL CHECK (status IN ('ok', 'partial', 'failed')),
  detail       TEXT        CHECK (length(detail) <= 500),
  counts       JSONB       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(counts) = 'object'),
  started_at   TIMESTAMPTZ NOT NULL,
  finished_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_market_data_runs_latest ON market_data_runs (provider, finished_at DESC);

GRANT SELECT ON market_securities, market_quotes, market_data_runs TO pfm_app;

CREATE TABLE investment_portfolios (
  id             INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name           TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  description    TEXT        CHECK (length(description) <= 500),
  currency       TEXT        NOT NULL DEFAULT 'EGP' CHECK (currency = 'EGP'),
  funding_mode   TEXT        NOT NULL DEFAULT 'standalone' CHECK (funding_mode IN ('standalone', 'linked')),
  valuation_mode TEXT        NOT NULL DEFAULT 'holdings' CHECK (valuation_mode IN ('holdings', 'manual')),
  status         TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_portfolios_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_investment_portfolios_name ON investment_portfolios (user_id, lower(name));

CREATE TABLE investment_assets (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id INTEGER     NOT NULL,
  name         TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  symbol       TEXT        CHECK (symbol ~ '^[A-Z0-9.]{1,20}$'),
  security_id  INTEGER     REFERENCES market_securities (id) ON DELETE SET NULL,
  price_source TEXT        NOT NULL DEFAULT 'manual' CHECK (price_source IN ('manual', 'provider')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_assets_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_investment_assets_portfolio_id UNIQUE (user_id, portfolio_id, id),
  CONSTRAINT fk_investment_assets_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_investment_assets_name ON investment_assets (portfolio_id, lower(name));
CREATE UNIQUE INDEX uq_investment_assets_symbol ON investment_assets (portfolio_id, symbol) WHERE symbol IS NOT NULL;
CREATE INDEX idx_investment_assets_security ON investment_assets (security_id) WHERE security_id IS NOT NULL;

CREATE TABLE investment_transactions (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id    INTEGER       NOT NULL,
  asset_id        INTEGER,
  type            TEXT          NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'buy', 'sell', 'dividend', 'fee', 'tax')),
  trade_date      DATE          NOT NULL,
  trade_time      TIME,
  quantity        NUMERIC(18,4) CHECK (quantity > 0),
  unit_price      NUMERIC(18,4) CHECK (unit_price > 0),
  gross_amount    NUMERIC(14,2) NOT NULL CHECK (gross_amount >= 0),
  fees            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  taxes           NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (taxes >= 0),
  net_amount      NUMERIC(14,2) NOT NULL CHECK (net_amount >= 0),
  notes           TEXT          CHECK (length(notes) <= 500),
  wallet_id       INTEGER,
  request_id      UUID,
  corrects_id     INTEGER,
  reversed_at     TIMESTAMPTZ,
  reversal_reason TEXT          CHECK (length(reversal_reason) <= 300),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_transactions_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_transactions_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE,
  -- The asset belongs to the same user and the same portfolio.
  CONSTRAINT fk_investment_transactions_asset FOREIGN KEY (user_id, portfolio_id, asset_id) REFERENCES investment_assets (user_id, portfolio_id, id),
  CONSTRAINT fk_investment_transactions_wallet FOREIGN KEY (user_id, wallet_id) REFERENCES wallets (user_id, id),
  CONSTRAINT fk_investment_transactions_corrects FOREIGN KEY (user_id, corrects_id) REFERENCES investment_transactions (user_id, id),
  -- Shape of each type.
  CONSTRAINT chk_investment_transactions_shape CHECK (
    (type IN ('buy', 'sell') AND asset_id IS NOT NULL AND quantity IS NOT NULL AND unit_price IS NOT NULL
       AND gross_amount = round(quantity * unit_price, 2))
    OR (type = 'dividend' AND asset_id IS NOT NULL AND quantity IS NULL AND unit_price IS NULL)
    OR (type IN ('deposit', 'withdrawal') AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
    OR (type IN ('fee', 'tax') AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  ),
  CONSTRAINT chk_investment_transactions_net CHECK (
    net_amount = CASE type
      WHEN 'buy' THEN gross_amount + fees + taxes
      WHEN 'sell' THEN gross_amount - fees - taxes
      WHEN 'dividend' THEN gross_amount - fees - taxes
      ELSE gross_amount END
  ),
  CONSTRAINT chk_investment_transactions_positive CHECK (type IN ('buy', 'sell') OR gross_amount > 0),
  -- Only capital moves can reach a wallet.
  CONSTRAINT chk_investment_transactions_wallet CHECK (wallet_id IS NULL OR type IN ('deposit', 'withdrawal')),
  CONSTRAINT chk_investment_transactions_reversal CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL)),
  CONSTRAINT chk_investment_transactions_corrects CHECK (corrects_id IS NULL OR corrects_id <> id)
);
CREATE INDEX idx_investment_transactions_portfolio ON investment_transactions (portfolio_id, trade_date, id);
CREATE INDEX idx_investment_transactions_asset ON investment_transactions (asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX idx_investment_transactions_wallet ON investment_transactions (wallet_id) WHERE wallet_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_transactions_request ON investment_transactions (user_id, request_id) WHERE request_id IS NOT NULL;
-- One correction per reversed transaction.
CREATE UNIQUE INDEX uq_investment_transactions_corrects ON investment_transactions (corrects_id) WHERE corrects_id IS NOT NULL;

CREATE TABLE investment_prices (
  id          INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id    INTEGER       NOT NULL,
  price       NUMERIC(18,4) NOT NULL CHECK (price > 0),
  price_date  DATE          NOT NULL,
  note        TEXT          CHECK (length(note) <= 300),
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_prices_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_investment_prices_day UNIQUE (asset_id, price_date),
  CONSTRAINT fk_investment_prices_asset FOREIGN KEY (user_id, asset_id) REFERENCES investment_assets (user_id, id) ON DELETE CASCADE
);

CREATE TABLE investment_valuations (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id   INTEGER       NOT NULL,
  valuation_date DATE          NOT NULL,
  value          NUMERIC(14,2) NOT NULL CHECK (value >= 0),
  note           TEXT          CHECK (length(note) <= 300),
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_valuations_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_investment_valuations_day UNIQUE (portfolio_id, valuation_date),
  CONSTRAINT fk_investment_valuations_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['investment_portfolios', 'investment_assets', 'investment_transactions', 'investment_prices', 'investment_valuations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_portfolios, investment_assets, investment_prices, investment_valuations TO pfm_app;
-- Transactions are never edited or deleted one by one: only reversed.
GRANT SELECT, INSERT ON investment_transactions TO pfm_app;
GRANT UPDATE (reversed_at, reversal_reason) ON investment_transactions TO pfm_app;

CREATE TRIGGER trg_investment_portfolios_updated_at BEFORE UPDATE ON investment_portfolios FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_assets_updated_at BEFORE UPDATE ON investment_assets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_prices_updated_at BEFORE UPDATE ON investment_prices FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_valuations_updated_at BEFORE UPDATE ON investment_valuations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_portfolios_audit AFTER UPDATE OR DELETE ON investment_portfolios FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_investment_transactions_audit AFTER UPDATE OR DELETE ON investment_transactions FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_investment_prices_audit AFTER UPDATE OR DELETE ON investment_prices FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_investment_valuations_audit AFTER UPDATE OR DELETE ON investment_valuations FOR EACH ROW EXECUTE FUNCTION audit_row_change();

CREATE OR REPLACE VIEW wallet_movements WITH (security_invoker = true) AS
  SELECT 'income'::text AS kind, id AS source_id, wallet_id, date, amount, description, created_at
    FROM income_transactions
  UNION ALL
  SELECT 'expense', id, wallet_id, date, amount, description, created_at
    FROM expense_transactions
  UNION ALL
  SELECT 'transfer_in', id, to_wallet_id, date, amount, notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'transfer_out', id, from_wallet_id, date, amount, notes, created_at
    FROM wallet_transfers
  UNION ALL
  SELECT 'loan_given', id, wallet_id, date, principal, borrower_name, created_at
    FROM loans WHERE affects_wallet
  UNION ALL
  SELECT 'loan_repayment_received', r.id, r.wallet_id, r.date, r.amount, l.borrower_name, r.created_at
    FROM loan_repayments r JOIN loans l ON l.id = r.loan_id
  UNION ALL
  SELECT 'debt_received', id, wallet_id, date, principal, lender_name, created_at
    FROM debts WHERE affects_wallet
  UNION ALL
  SELECT 'debt_repayment', r.id, r.wallet_id, r.date, r.amount, d.lender_name, r.created_at
    FROM debt_repayments r JOIN debts d ON d.id = r.debt_id
  UNION ALL
  SELECT CASE WHEN type = 'buy' THEN 'gold_purchase' ELSE 'gold_sale' END,
         id, wallet_id, date, purchase_price, description, created_at
    FROM gold_transactions WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_purchase', id, wallet_id, start_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE wallet_id IS NOT NULL
  UNION ALL
  SELECT 'certificate_redemption', id, redemption_wallet_id, redeemed_date, principal, bank_name || ' - ' || name, created_at
    FROM bank_certificates WHERE redemption_wallet_id IS NOT NULL AND redeemed_date IS NOT NULL
  UNION ALL
  SELECT 'association_payout', p.id, p.wallet_id, p.date, p.amount, a.name, p.created_at
    FROM association_payouts p JOIN associations a ON a.id = p.association_id
  UNION ALL
  SELECT CASE WHEN t.type = 'deposit' THEN 'investment_funding' ELSE 'investment_return' END,
         t.id, t.wallet_id, t.trade_date, t.net_amount, p.name, t.created_at
    FROM investment_transactions t JOIN investment_portfolios p ON p.id = t.portfolio_id
   WHERE t.wallet_id IS NOT NULL AND t.reversed_at IS NULL AND t.type IN ('deposit', 'withdrawal');
`,
};
