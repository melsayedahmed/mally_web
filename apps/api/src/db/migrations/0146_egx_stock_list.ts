import type { Migration } from './types';

/**
 * Every EGX stock in the system (2026-12-23): the list of listed stocks is kept from the price source itself, with
 * their sector and industry, and each stock's last six months of daily prices are read once.
 *
 * - market_securities: sector and industry (as the source classifies them; shown translated), and when the stock's
 *   price history was read (history_loaded_at, null = not yet). The automatic list's rows carry provider
 *   'tradingview'; admin-entered ones stay 'manual', and a name an admin corrected is kept.
 * - stock_quotes.backfill: a past day's close read from a history page, not during that day. It only fills days with
 *   no close, never counts as the day automatic prices started, and is copied to an account's stock only when the
 *   account has no price of its own for that stock (a history page may be adjusted for bonus shares and splits,
 *   while recorded prices are as traded).
 *
 * Additive only: nullable columns and one column with a constant default (no rewrite); no existing row changes.
 */
export const migration: Migration = {
  id: '0146_egx_stock_list',
  sql: /* sql */ `
ALTER TABLE market_securities ADD COLUMN sector TEXT CHECK (length(sector) <= 120);
ALTER TABLE market_securities ADD COLUMN industry TEXT CHECK (length(industry) <= 120);
ALTER TABLE market_securities ADD COLUMN history_loaded_at TIMESTAMPTZ;

ALTER TABLE stock_quotes ADD COLUMN backfill BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE stock_quotes ADD CONSTRAINT ck_stock_quotes_backfill CHECK (NOT backfill OR reading_time IS NULL);
`,
};
