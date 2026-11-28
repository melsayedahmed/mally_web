import type { Migration } from './types';

/**
 * Faster stock valuation: an index on a stock's prices in their chronological order.
 *
 * Valuing a portfolio needs only each stock's latest recorded price (the last by day, then the reading's
 * time with an untimed price first, then entry order). The two existing indexes are partial (untimed / timed
 * readings), so neither can answer "the latest price of this stock" — every valuation read the stock's
 * whole history. This index has exactly that order: read forward it is the history in order (charts,
 * indicators), read backward its first row is the latest price.
 *
 * Additive: an index only — no data, rule or result changes.
 */
export const migration: Migration = {
  id: '0116_investment_prices_asset_date',
  sql: /* sql */ `
CREATE INDEX IF NOT EXISTS idx_investment_prices_asset_date
  ON investment_prices (asset_id, price_date, price_time NULLS FIRST, id);
`,
};
