import type { Migration } from './types';

/**
 * EGX upgrade, phase 1 (data). Additive only: no existing row, amount or date changes.
 *
 * - investment_prices: an end-of-day price may carry its day's open, high, low and volume (all optional), and how it
 *   was entered (one at a time, the bulk screen, pasted from Excel or a CSV file). A reading with a time of day is an
 *   intraday reading: it carries no OHLCV. Existing prices keep NULLs and 'single'.
 * - investment_assets.asset_type: stock (every existing asset), fund (valued at its NAV per unit), ETF or other.
 * - market_index_manual_closes / _updates: any index the app defines (EGX30, EGX30 total return, EGX100, the Shariah
 *   index, sector indices, ...), not only EGX30 and EGX70EWI; the list itself lives in the shared code.
 *
 * Adjusted prices are never stored: the raw recorded prices stay as entered, and splits, bonus shares and cash
 * dividends recorded as corporate actions are applied on read.
 */
export const migration: Migration = {
  id: '0107_market_data',
  sql: /* sql */ `
ALTER TABLE investment_prices
  ADD COLUMN open         NUMERIC(18,4) CHECK (open > 0),
  ADD COLUMN high         NUMERIC(18,4) CHECK (high > 0),
  ADD COLUMN low          NUMERIC(18,4) CHECK (low > 0),
  ADD COLUMN volume       NUMERIC(20,0) CHECK (volume >= 0),
  ADD COLUMN entry_method TEXT NOT NULL DEFAULT 'single' CHECK (entry_method IN ('single', 'bulk', 'paste', 'csv'));
ALTER TABLE investment_prices ADD CONSTRAINT ck_investment_prices_ohlcv CHECK (
  (price_time IS NULL OR (open IS NULL AND high IS NULL AND low IS NULL AND volume IS NULL))
  AND (high IS NULL OR low IS NULL OR high >= low)
  AND (high IS NULL OR (high >= price AND (open IS NULL OR high >= open)))
  AND (low IS NULL OR (low <= price AND (open IS NULL OR low <= open)))
);

ALTER TABLE investment_assets
  ADD COLUMN asset_type TEXT NOT NULL DEFAULT 'stock' CHECK (asset_type IN ('stock', 'fund', 'etf', 'other'));

ALTER TABLE market_index_manual_closes DROP CONSTRAINT market_index_manual_closes_benchmark_check;
ALTER TABLE market_index_manual_closes ADD CONSTRAINT market_index_manual_closes_benchmark_check CHECK (benchmark ~ '^[A-Z0-9_]{2,30}$');
ALTER TABLE market_index_manual_updates DROP CONSTRAINT market_index_manual_updates_benchmark_check;
ALTER TABLE market_index_manual_updates ADD CONSTRAINT market_index_manual_updates_benchmark_check CHECK (benchmark ~ '^[A-Z0-9_]{2,30}$');
`,
};
