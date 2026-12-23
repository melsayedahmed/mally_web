import type { Migration } from './types';

/**
 * Automatic exchange rates (2026-12-23): fetched twice a day from free public rate services, no typing needed.
 *
 * - fx_rates: platform data, no user data — for each currency and day, units of it per 1 USD and the service it came
 *   from (one row per day: a later fetch that day replaces it). Written only by the internal job (the owner role);
 *   the app role reads it.
 * - exchange_rates.auto: an account's copy of those rates, one row per pair and day (buy = sell = mid: the services
 *   give the market's mid rate), added the first time the account needs its rates after a fetch. Everything that
 *   reads saved rates (conversions, card payments, purchases in another currency, reports, dollar returns) keeps
 *   reading exchange_rates; a transfer still keeps its own copy of the rate it applied.
 *
 * Additive only: a constant-default column (no rewrite) and one new table; no existing rate changes.
 */
export const migration: Migration = {
  id: '0143_fx_auto_rates',
  sql: /* sql */ `
CREATE TABLE fx_rates (
  currency   CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_date  DATE          NOT NULL,
  per_usd    NUMERIC(20,8) NOT NULL CHECK (per_usd > 0),
  source     TEXT          NOT NULL CHECK (length(source) BETWEEN 1 AND 60),
  fetched_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (currency, rate_date)
);
GRANT SELECT ON fx_rates TO pfm_app;

ALTER TABLE exchange_rates ADD COLUMN auto BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX uq_exchange_rates_auto_day ON exchange_rates (user_id, base_currency, quote_currency, effective_date) WHERE auto;
`,
};
