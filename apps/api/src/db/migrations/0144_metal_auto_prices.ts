import type { Migration } from './types';

/**
 * Automatic gold and silver prices (2026-12-23): fetched every 6 hours from Egyptian gold-price sites, no typing
 * needed.
 *
 * - metal_prices: platform data, no user data — every fetch keeps, per metal and purity (gold 18/21/22/24, silver
 *   999/925/900/800), what a customer pays per gram (buy), what a shop pays for it (sell), the world price of the
 *   same purity at that moment, the source and whether it is an Egyptian market price (local) or worked out from the
 *   world price. Written only by the internal job (the owner role); the app role reads it.
 * - An account's «سعر الذهب اليوم» stays in gold_pricing (the day's latest per purity) and gold_price_updates (every
 *   update): the first time the account needs its prices after a fetch, the new readings are copied there as
 *   automatic updates (source 'auto', the service in auto_source, the reading in metal_price_id — once per account).
 *   Everything that reads those prices (holdings, the calculator, zakat, history) keeps reading them.
 * - Prices are no longer typed by hand, so the daily XP for typing them (daily_gold_prices) is switched off; XP
 *   already earned stays.
 *
 * Additive only: nullable columns (no rewrite), a wider source check, one new table; no existing price changes.
 */
export const migration: Migration = {
  id: '0144_metal_auto_prices',
  sql: /* sql */ `
CREATE TABLE metal_prices (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  metal          TEXT          NOT NULL CHECK (metal IN ('gold', 'silver')),
  purity         SMALLINT      NOT NULL,
  price_date     DATE          NOT NULL,
  buy_per_gram   NUMERIC(14,2) NOT NULL CHECK (buy_per_gram > 0),
  sell_per_gram  NUMERIC(14,2) NOT NULL CHECK (sell_per_gram > 0 AND sell_per_gram <= buy_per_gram),
  world_per_gram NUMERIC(14,2) CHECK (world_per_gram > 0),
  source         TEXT          NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  local          BOOLEAN       NOT NULL,
  fetched_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT ck_metal_prices_purity CHECK ((metal = 'gold' AND purity IN (18, 21, 22, 24)) OR (metal = 'silver' AND purity IN (999, 925, 900, 800)))
);
CREATE INDEX idx_metal_prices_latest ON metal_prices (metal, purity, fetched_at DESC);
GRANT SELECT ON metal_prices TO pfm_app;

ALTER TABLE gold_pricing ADD COLUMN auto_source TEXT CHECK (length(auto_source) <= 80);

ALTER TABLE gold_price_updates DROP CONSTRAINT gold_price_updates_source_check;
ALTER TABLE gold_price_updates ADD CONSTRAINT ck_gold_price_updates_source CHECK (source IN ('manual', 'auto'));
ALTER TABLE gold_price_updates ADD COLUMN auto_source TEXT CHECK (length(auto_source) <= 80);
ALTER TABLE gold_price_updates ADD COLUMN metal_price_id INTEGER;
ALTER TABLE gold_price_updates ADD CONSTRAINT ck_gold_price_updates_auto CHECK ((source = 'auto') = (metal_price_id IS NOT NULL));
CREATE UNIQUE INDEX uq_gold_price_updates_auto ON gold_price_updates (user_id, metal_price_id) WHERE metal_price_id IS NOT NULL;

UPDATE xp_rules SET enabled = false, updated_at = now() WHERE action = 'daily_gold_prices';
`,
};
