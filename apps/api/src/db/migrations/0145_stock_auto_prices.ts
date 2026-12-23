import type { Migration } from './types';

/**
 * Automatic EGX prices (2026-12-23): listed stocks and the main indices are read from public market pages during the
 * session, no typing needed (market-data/stock-prices.ts).
 *
 * - stock_quotes: platform data, no user data. Every reading of a listed stock (kind 'stock', its ticker) or of an
 *   index (kind 'index', the app's benchmark id): during the session a reading at its Cairo time (reading_time, before
 *   the 14:30 close), after it the day's close (reading_time NULL) with its open / high / low / volume. A close read
 *   again with other figures is a new row (the latest one counts). Written only by the internal job (the owner role);
 *   the app role reads it.
 * - An account's prices stay where they are: the first time the account needs them after a fetch, the new readings
 *   of the stocks it holds are copied into investment_prices (entry_method 'auto', the service in auto_source, the
 *   reading in stock_quote_id) and the index readings into market_index_manual_closes / market_index_readings — so
 *   valuation, charts, the day replay, alerts and decisions keep reading what they read. A day's close replaces the
 *   price typed for that day (the old value stays in audit_log).
 * - Prices are no longer typed for those stocks, so the daily XP for typing them (daily_stock_prices) is switched
 *   off; XP already earned stays.
 *
 * Additive only: nullable columns (no rewrite), wider checks, one new table; no existing price changes.
 */
export const migration: Migration = {
  id: '0145_stock_auto_prices',
  sql: /* sql */ `
CREATE TABLE stock_quotes (
  id           INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         TEXT          NOT NULL CHECK (kind IN ('stock', 'index')),
  symbol       TEXT          NOT NULL CHECK (symbol ~ '^[A-Z0-9_.]{1,30}$'),
  market_date  DATE          NOT NULL,
  reading_time TIME(0)       CHECK (reading_time >= '10:00' AND reading_time < '14:30'),
  price        NUMERIC(18,4) NOT NULL CHECK (price > 0),
  open         NUMERIC(18,4) CHECK (open > 0),
  high         NUMERIC(18,4) CHECK (high > 0),
  low          NUMERIC(18,4) CHECK (low > 0),
  volume       NUMERIC(20,0) CHECK (volume >= 0),
  source       TEXT          NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  fetched_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT ck_stock_quotes_bar CHECK (
    (reading_time IS NULL OR (open IS NULL AND high IS NULL AND low IS NULL AND volume IS NULL))
    AND (high IS NULL OR low IS NULL OR high >= low)
    AND (high IS NULL OR (high >= price AND (open IS NULL OR high >= open)))
    AND (low IS NULL OR (low <= price AND (open IS NULL OR low <= open)))
  )
);
CREATE INDEX idx_stock_quotes_symbol ON stock_quotes (kind, symbol, id);
-- One reading per moment; a close may be read again with other figures (each one kept, the latest counts).
CREATE UNIQUE INDEX uq_stock_quotes_reading ON stock_quotes (kind, symbol, market_date, reading_time) WHERE reading_time IS NOT NULL;
CREATE INDEX idx_stock_quotes_close ON stock_quotes (kind, symbol, market_date, id) WHERE reading_time IS NULL;
GRANT SELECT ON stock_quotes TO pfm_app;

ALTER TABLE investment_prices DROP CONSTRAINT investment_prices_entry_method_check;
ALTER TABLE investment_prices ADD CONSTRAINT ck_investment_prices_entry_method CHECK (entry_method IN ('single', 'bulk', 'paste', 'csv', 'auto'));
ALTER TABLE investment_prices ADD COLUMN stock_quote_id INTEGER;
ALTER TABLE investment_prices ADD COLUMN auto_source TEXT CHECK (length(auto_source) <= 80);
ALTER TABLE investment_prices ADD CONSTRAINT ck_investment_prices_auto CHECK ((entry_method = 'auto') = (stock_quote_id IS NOT NULL));
CREATE INDEX idx_investment_prices_quote ON investment_prices (asset_id, stock_quote_id) WHERE stock_quote_id IS NOT NULL;

ALTER TABLE market_index_manual_closes ADD COLUMN stock_quote_id INTEGER;
ALTER TABLE market_index_manual_closes ADD COLUMN auto_source TEXT CHECK (length(auto_source) <= 80);
ALTER TABLE market_index_manual_closes ADD CONSTRAINT ck_market_index_manual_closes_auto CHECK ((auto_source IS NULL) = (stock_quote_id IS NULL));
ALTER TABLE market_index_manual_updates ADD COLUMN auto_source TEXT CHECK (length(auto_source) <= 80);
ALTER TABLE market_index_readings DROP CONSTRAINT market_index_readings_entry_method_check;
ALTER TABLE market_index_readings ADD CONSTRAINT ck_market_index_readings_entry_method CHECK (entry_method IN ('single', 'bulk', 'paste', 'csv', 'auto'));
ALTER TABLE market_index_readings ADD COLUMN stock_quote_id INTEGER;
ALTER TABLE market_index_readings ADD CONSTRAINT ck_market_index_readings_auto CHECK ((entry_method = 'auto') = (stock_quote_id IS NOT NULL));

UPDATE xp_rules SET enabled = false, updated_at = now() WHERE action = 'daily_stock_prices';
`,
};
