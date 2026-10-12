import type { Migration } from './types';

/**
 * Investment insights (additive only: no existing row is changed).
 *
 * User data (Row Level Security, same-user composite keys):
 * - investment_dividends: dividend records of a stock — expected (your
 *   estimate), announced, confirmed or received — with per-share amount,
 *   eligible shares, gross, fees, withheld taxes and net (checked here).
 *   Only "received" is money: it points at exactly one dividend transaction
 *   of the portfolio (the record never adds cash itself), and one
 *   transaction can back only one record. The same dividend (stock, payment
 *   date, amount per share) is recorded once; request_id makes a retried
 *   request return the first record.
 * - investment_journal_entries: optional notes on decisions (thesis, target,
 *   horizon, risks, assumptions, follow-up, outcome, lessons, tags), linked
 *   to a stock and / or a transaction of the same portfolio.
 * - investment_scenarios: saved what-if price changes (hypothetical only).
 * - investment_rebalance_plans: target allocation per portfolio.
 *
 * Market data (shared reference data, written only by the server's job):
 * - market_benchmark_closes: index closes from the configured provider.
 * - market_news: headlines with source, link and publication time, matched
 *   to tickers; unique per provider and link (no duplicates).
 * - market_data_runs also logs 'benchmarks' and 'news' refreshes.
 */
export const migration: Migration = {
  id: '0040_investment_insights',
  sql: /* sql */ `
ALTER TABLE market_data_runs DROP CONSTRAINT market_data_runs_kind_check;
ALTER TABLE market_data_runs ADD CONSTRAINT market_data_runs_kind_check CHECK (kind IN ('symbols', 'quotes', 'benchmarks', 'news'));

CREATE TABLE market_benchmark_closes (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  benchmark    TEXT          NOT NULL CHECK (benchmark ~ '^[A-Z0-9]{2,20}$'),
  provider     TEXT          NOT NULL CHECK (provider ~ '^[a-z0-9_]{1,30}$'),
  data_type    TEXT          NOT NULL CHECK (data_type IN ('real_time', 'delayed', 'end_of_day')),
  close        NUMERIC(18,4) NOT NULL CHECK (close > 0),
  currency     TEXT          NOT NULL DEFAULT 'EGP' CHECK (currency ~ '^[A-Z]{3}$'),
  market_date  DATE          NOT NULL,
  retrieved_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_benchmark_closes_day UNIQUE (benchmark, provider, market_date)
);
CREATE INDEX idx_market_benchmark_closes_latest ON market_benchmark_closes (benchmark, market_date DESC);

CREATE TABLE market_news (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider     TEXT        NOT NULL CHECK (provider ~ '^[a-z0-9_]{1,30}$'),
  url          TEXT        NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 2000),
  headline     TEXT        NOT NULL CHECK (length(btrim(headline)) BETWEEN 1 AND 500),
  source_name  TEXT        CHECK (length(source_name) <= 200),
  published_at TIMESTAMPTZ NOT NULL,
  symbols      TEXT[]      NOT NULL DEFAULT '{}' CHECK (cardinality(symbols) <= 50),
  retrieved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_news_link UNIQUE (provider, url)
);
CREATE INDEX idx_market_news_symbols ON market_news USING GIN (symbols);
CREATE INDEX idx_market_news_published ON market_news (published_at DESC);

GRANT SELECT ON market_benchmark_closes, market_news TO pfm_app;

CREATE TABLE investment_dividends (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id       INTEGER       NOT NULL,
  status         TEXT          NOT NULL CHECK (status IN ('expected', 'announced', 'confirmed', 'received')),
  per_share      NUMERIC(18,4) NOT NULL CHECK (per_share > 0),
  quantity       NUMERIC(18,4) NOT NULL CHECK (quantity > 0),
  gross_amount   NUMERIC(14,2) NOT NULL CHECK (gross_amount > 0),
  fees           NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  taxes          NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (taxes >= 0),
  net_amount     NUMERIC(14,2) NOT NULL CHECK (net_amount >= 0),
  ex_date        DATE,
  payment_date   DATE          NOT NULL,
  notes          TEXT          CHECK (length(notes) <= 500),
  transaction_id INTEGER,
  request_id     UUID,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_dividends_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_dividends_asset FOREIGN KEY (user_id, asset_id) REFERENCES investment_assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_dividends_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES investment_transactions (user_id, id),
  CONSTRAINT ck_investment_dividends_amounts CHECK (gross_amount = round(per_share * quantity, 2) AND net_amount = gross_amount - fees - taxes),
  CONSTRAINT ck_investment_dividends_received CHECK ((status = 'received') = (transaction_id IS NOT NULL)),
  CONSTRAINT ck_investment_dividends_dates CHECK (ex_date IS NULL OR ex_date <= payment_date)
);
CREATE INDEX idx_investment_dividends_asset ON investment_dividends (user_id, asset_id, payment_date);
-- One record per dividend transaction, one record per dividend, one record per request.
CREATE UNIQUE INDEX uq_investment_dividends_transaction ON investment_dividends (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_dividends_same ON investment_dividends (asset_id, payment_date, per_share);
CREATE UNIQUE INDEX uq_investment_dividends_request ON investment_dividends (user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE investment_journal_entries (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id   INTEGER       NOT NULL,
  asset_id       INTEGER,
  transaction_id INTEGER,
  entry_date     DATE          NOT NULL,
  kind           TEXT          NOT NULL CHECK (kind IN ('buy', 'hold', 'sell', 'watch', 'review', 'other')),
  title          TEXT          NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  thesis         TEXT          CHECK (length(thesis) <= 4000),
  price_target   NUMERIC(18,4) CHECK (price_target > 0),
  horizon        TEXT          CHECK (horizon IN ('short', 'medium', 'long')),
  review_date    DATE,
  risks          TEXT          CHECK (length(risks) <= 4000),
  assumptions    TEXT          CHECK (length(assumptions) <= 4000),
  follow_up      TEXT          CHECK (length(follow_up) <= 4000),
  outcome        TEXT          CHECK (length(outcome) <= 4000),
  lessons        TEXT          CHECK (length(lessons) <= 4000),
  tags           TEXT[]        NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10),
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_journal_entries_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_journal_entries_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_journal_entries_asset FOREIGN KEY (user_id, portfolio_id, asset_id) REFERENCES investment_assets (user_id, portfolio_id, id),
  CONSTRAINT fk_investment_journal_entries_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES investment_transactions (user_id, id)
);
CREATE INDEX idx_investment_journal_entries_portfolio ON investment_journal_entries (portfolio_id, entry_date DESC, id DESC);
CREATE INDEX idx_investment_journal_entries_asset ON investment_journal_entries (asset_id) WHERE asset_id IS NOT NULL;

CREATE TABLE investment_scenarios (
  id             INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id   INTEGER      NOT NULL,
  name           TEXT         NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  global_percent NUMERIC(6,2) CHECK (global_percent BETWEEN -100 AND 1000),
  items          JSONB        NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 100),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_scenarios_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_scenarios_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_investment_scenarios_name ON investment_scenarios (portfolio_id, lower(name));

CREATE TABLE investment_rebalance_plans (
  id                INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id           INTEGER      NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id      INTEGER      NOT NULL,
  targets           JSONB        NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(targets) = 'array' AND jsonb_array_length(targets) <= 100),
  cash_percent      NUMERIC(5,2) CHECK (cash_percent BETWEEN 0 AND 100),
  remainder_to_cash BOOLEAN      NOT NULL DEFAULT false,
  whole_shares      BOOLEAN      NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_rebalance_plans_portfolio UNIQUE (portfolio_id),
  CONSTRAINT fk_investment_rebalance_plans_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['investment_dividends', 'investment_journal_entries', 'investment_scenarios', 'investment_rebalance_plans'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_updated_at BEFORE UPDATE ON %1$I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_dividends, investment_journal_entries, investment_scenarios, investment_rebalance_plans TO pfm_app;
`,
};
