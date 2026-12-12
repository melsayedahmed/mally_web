import type { Migration } from './types';

/**
 * Gold calculator per karat (حاسبة الذهب لكل عيار): until now every row priced 24K bars from the latest 24K price.
 * Each row now names the karat it prices (18, 21, 22 or 24); a karat's rows use that karat's own latest «سعر الذهب
 * اليوم» and their own commission and cash back per gram, and they value the pieces of that karat and weight.
 *
 * - gold_calculator_rows.karat: SMALLINT, NOT NULL DEFAULT 24 — every existing row is a 24K row, exactly as it
 *   priced before; the seed function (unchanged) keeps adding 24K rows.
 * - One row per weight per karat: the unique key (user_id, weight_grams) becomes (user_id, karat, weight_grams), and
 *   seed_gold_calculator() (0053) names the new key in its ON CONFLICT — same 24K starting rows, same once-only mark.
 *
 * Additive: no row, amount, price or recorded purchase changes; 24K values stay what they were. Pieces of another
 * karat keep their value from the weight-price list until a row of their karat and weight is added.
 */
export const migration: Migration = {
  id: '0135_gold_calculator_karats',
  sql: /* sql */ `
ALTER TABLE gold_calculator_rows
  ADD COLUMN karat SMALLINT NOT NULL DEFAULT 24 CONSTRAINT chk_gold_calculator_rows_karat CHECK (karat IN (18, 21, 22, 24));
ALTER TABLE gold_calculator_rows DROP CONSTRAINT uq_gold_calculator_rows_weight;
ALTER TABLE gold_calculator_rows ADD CONSTRAINT uq_gold_calculator_rows_karat_weight UNIQUE (user_id, karat, weight_grams);

CREATE OR REPLACE FUNCTION seed_gold_calculator() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings SET gold_calculator_seeded_at = now() WHERE gold_calculator_seeded_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO gold_calculator_rows (karat, weight_grams, commission_per_gram, cashback_per_gram)
    VALUES (24, 1, 185, 28.5), (24, 2.5, 110, 28.5), (24, 5, 85, 28.5), (24, 10, 82, 28.5), (24, 20, 80, 28.5),
           (24, 31.1, 79, 28.5), (24, 50, 77, 28.5), (24, 100, 75, 28.5), (24, 116.65, 65, 17)
    ON CONFLICT (user_id, karat, weight_grams) DO NOTHING;
END $$;
`,
};
