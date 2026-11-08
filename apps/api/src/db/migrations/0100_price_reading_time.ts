import type { Migration } from './types';

/**
 * Several manual price readings of a stock on the same day.
 * - investment_prices.price_time: the reading's time of day in the application timezone (Africa/Cairo),
 *   hours and minutes, optional. Existing prices keep no time (nothing is filled in for them).
 * - Uniqueness: at most one untimed price per stock and day (the previous rule, unchanged for untimed
 *   prices), and one reading per stock, day and time. Mixing untimed and timed prices on one day is
 *   refused by the API.
 * Only this table's column and indexes change: no data row, Row Level Security policy, grant or trigger.
 */
export const migration: Migration = {
  id: '0100_price_reading_time',
  sql: /* sql */ `
ALTER TABLE investment_prices ADD COLUMN price_time TIME(0) CHECK (extract(second FROM price_time) = 0);
ALTER TABLE investment_prices DROP CONSTRAINT uq_investment_prices_day;
CREATE UNIQUE INDEX uq_investment_prices_day ON investment_prices (asset_id, price_date) WHERE price_time IS NULL;
CREATE UNIQUE INDEX uq_investment_prices_reading ON investment_prices (asset_id, price_date, price_time) WHERE price_time IS NOT NULL;
`,
};
