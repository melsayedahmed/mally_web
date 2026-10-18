import type { Migration } from './types';

/**
 * Gold price history: every price update kept as it was entered.
 *
 * gold_pricing already keeps one price per karat per day (the day's latest:
 * the chart's point and, for the newest day, the current price). A second
 * update on the same day replaced that day's figures with nothing but the
 * audit log behind it. gold_price_updates records each update that changed
 * something — karat, the effective day, buy / sell / cash back per gram,
 * currency and unit (EGP per gram, the only ones the gold module uses), how
 * it was entered and when — so same-day changes stay visible.
 *
 * Append-only (no UPDATE or DELETE grant). Additive: no existing row changes,
 * and nothing is backfilled — updates made before this migration have no
 * record here (their day's final price is still in gold_pricing); no time or
 * earlier same-day price is invented for them.
 */
export const migration: Migration = {
  id: '0058_gold_price_updates',
  sql: /* sql */ `
CREATE TABLE gold_price_updates (
  id                  INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  date                DATE          NOT NULL,
  karat               SMALLINT      NOT NULL CHECK (karat IN (18, 21, 22, 24)),
  buy_price_per_gram  NUMERIC(14,2) NOT NULL CHECK (buy_price_per_gram > 0),
  sell_price_per_gram NUMERIC(14,2) NOT NULL CHECK (sell_price_per_gram > 0),
  cashback_per_gram   NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (cashback_per_gram >= 0),
  currency            TEXT          NOT NULL DEFAULT 'EGP' CHECK (currency = 'EGP'),
  unit                TEXT          NOT NULL DEFAULT 'gram' CHECK (unit = 'gram'),
  source              TEXT          NOT NULL DEFAULT 'manual' CHECK (source IN ('manual')),
  recorded_at         TIMESTAMPTZ   NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_gold_price_updates_karat_date ON gold_price_updates (user_id, karat, date, recorded_at);

ALTER TABLE gold_price_updates ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON gold_price_updates USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- History: written once, never edited or deleted one by one.
GRANT SELECT, INSERT ON gold_price_updates TO pfm_app;
`,
};
