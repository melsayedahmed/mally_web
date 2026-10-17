import type { Migration } from './types';

/**
 * Gold calculator as the workbook calculates it (owner's decision, 2026-10-17):
 * a row's buy and sell prices are no longer typed — they are
 *   R = (L2 + commission) × weight,  S = (L3 + cash back) × weight
 * from the latest 24K «سعر الذهب اليوم» (L2 = buy, L3 = sell per gram), and S
 * values the purchases of exactly that weight.
 *
 * Nothing is deleted: buy_price / sell_price (the totals typed under 0052)
 * become optional and are no longer read or written; every row keeps its
 * weight, commission and cash back. The seed function now writes only those.
 * Its rows reproduce the provided totals exactly with L2 = 7,251.50 and
 * L3 = 7,308.50 (each provided total is (7,251.50 + commission) × weight and
 * (7,308.50 + cash back) × weight).
 *
 * New accounts are seeded when they register: seed_workspace() (0013, the
 * starter data every registration creates) now ends with
 * seed_gold_calculator(), so a purchase is valued from the calculator from the
 * first day, whether or not the calculator was ever opened. Its other
 * statements are exactly those of 0013.
 */
export const migration: Migration = {
  id: '0053_gold_calculator_formulas',
  sql: /* sql */ `
ALTER TABLE gold_calculator_rows ALTER COLUMN buy_price DROP NOT NULL;
ALTER TABLE gold_calculator_rows ALTER COLUMN sell_price DROP NOT NULL;
COMMENT ON COLUMN gold_calculator_rows.buy_price IS 'Unused since 0053: totals typed before the calculator used the workbook formulas (kept, not read).';
COMMENT ON COLUMN gold_calculator_rows.sell_price IS 'Unused since 0053: totals typed before the calculator used the workbook formulas (kept, not read).';

CREATE OR REPLACE FUNCTION seed_gold_calculator() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings SET gold_calculator_seeded_at = now() WHERE gold_calculator_seeded_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO gold_calculator_rows (weight_grams, commission_per_gram, cashback_per_gram)
    VALUES (1, 185, 28.5), (2.5, 110, 28.5), (5, 85, 28.5), (10, 82, 28.5), (20, 80, 28.5),
           (31.1, 79, 28.5), (50, 77, 28.5), (100, 75, 28.5), (116.65, 65, 17)
    ON CONFLICT (user_id, weight_grams) DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION seed_workspace() RETURNS void
LANGUAGE sql AS $$
  INSERT INTO settings (id) VALUES (1);

  INSERT INTO expense_categories (name, kind, color, is_system, sort_order) VALUES
    ('جمعيات', 'obligation', '#9333ea', true,  20),
    ('أخرى',   'other',      '#64748b', false, 999),
    ('بنزين',  'essential',  '#ea580c', false, 10),
    ('قهوة',   'lifestyle',  '#92400e', false, 50),
    ('أكل',    'essential',  '#16a34a', false, 30),
    ('شرب',    'essential',  '#0891b2', false, 40);

  INSERT INTO income_sources (name, type, is_system) VALUES
    ('مرتب',        'salary',     false),
    ('عائد شهادات', 'investment', true),
    ('فريلانس',     'freelance',  false),
    ('من الأهل',    'family',     false),
    ('أخرى',        'other',      false);

  INSERT INTO wallets (name, type, opening_balance, opening_date, color) VALUES
    ('كاش',        'cash',     0, date_trunc('month', current_date)::date, '#0f766e'),
    ('إنستاباي',    'e_wallet', 0, date_trunc('month', current_date)::date, '#7c3aed'),
    ('فودافون كاش', 'e_wallet', 0, date_trunc('month', current_date)::date, '#dc2626'),
    ('فوري',       'e_wallet', 0, date_trunc('month', current_date)::date, '#ca8a04');

  SELECT seed_gold_calculator();
$$;
`,
};
