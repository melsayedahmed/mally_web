import type { Migration } from './types';

/**
 * Gold calculator table (حاسبة الذهب): each account's own list of pieces —
 * weight, commission per gram, cash back per gram, and the buy and sell
 * prices of that piece — used by the calculator and the purchase form.
 *
 * Values are stored exactly as entered (NUMERIC without a fixed scale, at
 * most 3 decimals for grams and 4 for amounts), so 853469.725 stays
 * 853469.725. One row per weight per account (2.5 and 2.50 are the same
 * weight). The table never values holdings: valuation stays with
 * gold_weight_prices, which a row's sell price reaches only when the user
 * copies it there.
 *
 * Seeding, exactly once per account: seed_gold_calculator() inserts the
 * starting rows and marks settings.gold_calculator_seeded_at; it does
 * nothing once the mark is set, so edited or deleted rows are never reset.
 * Existing accounts are seeded here; a new account the first time it opens
 * the calculator (the API calls the function before reading the table).
 * Historical gold transactions are not touched.
 */
const SEED_ROWS = /* sql */ `
  (1,      185, 28.5, 7436.5,     7337),
  (2.5,    110, 28.5, 18403.75,   18342.5),
  (5,      85,  28.5, 36682.5,    36685),
  (10,     82,  28.5, 73335,      73370),
  (20,     80,  28.5, 146630,     146740),
  (31.1,   79,  28.5, 227978.55,  228180.7),
  (50,     77,  28.5, 366425,     366850),
  (100,    75,  28.5, 732650,     733700),
  (116.65, 65,  17,   853469.725, 854519.575)`;

export const migration: Migration = {
  id: '0052_gold_calculator',
  sql: /* sql */ `
CREATE TABLE gold_calculator_rows (
  id                  INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  weight_grams        NUMERIC     NOT NULL CHECK (weight_grams > 0 AND weight_grams < 1000000 AND scale(weight_grams) <= 3),
  commission_per_gram NUMERIC     NOT NULL CHECK (commission_per_gram >= 0 AND commission_per_gram < 1000000000000 AND scale(commission_per_gram) <= 4),
  cashback_per_gram   NUMERIC     NOT NULL CHECK (cashback_per_gram >= 0 AND cashback_per_gram < 1000000000000 AND scale(cashback_per_gram) <= 4),
  buy_price           NUMERIC     NOT NULL CHECK (buy_price >= 0 AND buy_price < 1000000000000 AND scale(buy_price) <= 4),
  sell_price          NUMERIC     NOT NULL CHECK (sell_price >= 0 AND sell_price < 1000000000000 AND scale(sell_price) <= 4),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_gold_calculator_rows_weight UNIQUE (user_id, weight_grams)
);
ALTER TABLE gold_calculator_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON gold_calculator_rows USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON gold_calculator_rows TO pfm_app;
CREATE TRIGGER trg_gold_calculator_rows_updated_at BEFORE UPDATE ON gold_calculator_rows
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE settings ADD COLUMN gold_calculator_seeded_at TIMESTAMPTZ;

-- The starting rows for the signed-in account, once.
CREATE FUNCTION seed_gold_calculator() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings SET gold_calculator_seeded_at = now() WHERE gold_calculator_seeded_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO gold_calculator_rows (weight_grams, commission_per_gram, cashback_per_gram, buy_price, sell_price)
    VALUES ${SEED_ROWS}
    ON CONFLICT (user_id, weight_grams) DO NOTHING;
END $$;
GRANT EXECUTE ON FUNCTION seed_gold_calculator() TO pfm_app;

-- Every existing account, once (their settings row is marked in the same statement set).
INSERT INTO gold_calculator_rows (user_id, weight_grams, commission_per_gram, cashback_per_gram, buy_price, sell_price)
  SELECT s.user_id, v.w, v.c, v.cb, v.b, v.s
    FROM settings s
   CROSS JOIN (VALUES ${SEED_ROWS}) AS v (w, c, cb, b, s)
   WHERE s.gold_calculator_seeded_at IS NULL
  ON CONFLICT (user_id, weight_grams) DO NOTHING;
UPDATE settings SET gold_calculator_seeded_at = now() WHERE gold_calculator_seeded_at IS NULL;
`,
};
