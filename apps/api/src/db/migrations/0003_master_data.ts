import type { Migration } from './types';

/**
 * Settings & master data.
 *
 * - One lifecycle for categories, wallets and income sources:
 *   status = active | inactive | archived (replaces is_archived / is_active).
 * - Names are compared through normalize_name(): case, surrounding/repeated
 *   whitespace, tashkeel/tatweel and common Arabic letter variants
 *   (أ إ آ ٱ → ا, ى → ي, ة → ه) are ignored, so "قهوة" and "قهوه " clash.
 * - Categories get a default monthly budget; budgets(year, month) rows remain
 *   per-month overrides.
 * - Business statuses: loans/debts open|settled, associations active|completed.
 * - Seeds the user's initial categories, wallets and income sources.
 */
export const migration: Migration = {
  id: '0003_master_data',
  sql: /* sql */ `
CREATE FUNCTION normalize_name(t TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT translate(
    regexp_replace(
      regexp_replace(lower(btrim(t)), '[\\u064B-\\u0652\\u0640]', '', 'g'),
      '\\s+', ' ', 'g'),
    'أإآٱىة', 'اااايه')
$$;

-- ------------------------------------------------------------------ expense categories

ALTER TABLE expense_categories
  ADD COLUMN monthly_budget NUMERIC(14,2) CHECK (monthly_budget >= 0),
  ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived'));
UPDATE expense_categories SET status = 'archived' WHERE is_archived;
DROP INDEX uq_expense_categories_name;
ALTER TABLE expense_categories DROP COLUMN is_archived;
-- Duplicate names are only forbidden among non-archived categories.
CREATE UNIQUE INDEX uq_expense_categories_name ON expense_categories (normalize_name(name)) WHERE status <> 'archived';
CREATE INDEX idx_expense_categories_status ON expense_categories (status);
ALTER TABLE expense_categories ADD CONSTRAINT chk_expense_categories_system_active
  CHECK (NOT is_system OR status = 'active');

-- ------------------------------------------------------------------ wallets

ALTER TABLE wallets
  ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived'));
UPDATE wallets SET status = 'archived' WHERE is_archived;
DROP INDEX uq_wallets_name;
ALTER TABLE wallets DROP COLUMN is_archived;
-- Wallet names are unique across all wallets, archived included.
CREATE UNIQUE INDEX uq_wallets_name ON wallets (normalize_name(name));
CREATE INDEX idx_wallets_status ON wallets (status);
-- Only credit cards may start below zero.
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_opening_balance CHECK (opening_balance >= 0 OR type = 'card');

-- ------------------------------------------------------------------ income sources

ALTER TABLE income_sources
  ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived'));
UPDATE income_sources SET status = 'inactive' WHERE NOT is_active;
DROP INDEX uq_income_sources_name;
DROP INDEX idx_income_sources_active;
ALTER TABLE income_sources DROP COLUMN is_active;
CREATE UNIQUE INDEX uq_income_sources_name ON income_sources (normalize_name(name)) WHERE status <> 'archived';
CREATE INDEX idx_income_sources_status ON income_sources (status);
ALTER TABLE income_sources ADD CONSTRAINT chk_income_sources_system_active
  CHECK (NOT is_system OR status = 'active');
ALTER TABLE income_sources DROP CONSTRAINT income_sources_type_check;
ALTER TABLE income_sources ADD CONSTRAINT income_sources_type_check
  CHECK (type IN ('salary', 'freelance', 'family', 'business', 'investment', 'rental', 'other'));

-- ------------------------------------------------------------------ business statuses

UPDATE loans SET status = 'open' WHERE status = 'partially_settled';
ALTER TABLE loans DROP CONSTRAINT loans_status_check;
ALTER TABLE loans ADD CONSTRAINT loans_status_check CHECK (status IN ('open', 'settled'));

UPDATE debts SET status = 'open' WHERE status = 'partially_settled';
ALTER TABLE debts DROP CONSTRAINT debts_status_check;
ALTER TABLE debts ADD CONSTRAINT debts_status_check CHECK (status IN ('open', 'settled'));

UPDATE associations SET status = 'completed' WHERE status = 'cancelled';
ALTER TABLE associations DROP CONSTRAINT associations_status_check;
ALTER TABLE associations ADD CONSTRAINT associations_status_check CHECK (status IN ('active', 'completed'));

-- ------------------------------------------------------------------ seed: categories

-- Replace the generic starter categories with the user's own list, but only
-- those never used anywhere (no transactions, budgets or plan items).
DELETE FROM expense_categories c
 WHERE NOT c.is_system
   AND c.name IN ('طعام وبقالة', 'سكن وإيجار', 'فواتير ومرافق', 'مواصلات', 'صحة وعلاج', 'تعليم',
                  'اتصالات وإنترنت', 'ملابس', 'ترفيه وخروجات', 'هدايا ومناسبات')
   AND NOT EXISTS (SELECT 1 FROM expense_transactions e WHERE e.category_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.category_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM payday_plan_items p WHERE p.category_id = c.id);

UPDATE expense_categories SET sort_order = 20 WHERE is_system AND name = 'جمعيات';

INSERT INTO expense_categories (name, kind, color, sort_order)
SELECT v.name, v.kind, v.color, v.sort_order
  FROM (VALUES
    ('بنزين', 'essential', '#ea580c', 10),
    ('أكل',   'essential', '#16a34a', 30),
    ('شرب',   'essential', '#0891b2', 40),
    ('قهوة',  'lifestyle', '#92400e', 50)
  ) AS v (name, kind, color, sort_order)
 WHERE NOT EXISTS (
   SELECT 1 FROM expense_categories c
    WHERE normalize_name(c.name) = normalize_name(v.name) AND c.status <> 'archived');

-- ------------------------------------------------------------------ seed: wallets

-- Starter wallets for a brand-new installation only. Opening date = start of
-- the current month (beginning of the tracking period).
INSERT INTO wallets (name, type, opening_balance, opening_date, color)
SELECT v.name, v.type, 0, date_trunc('month', current_date)::date, v.color
  FROM (VALUES
    (1, 'كاش',         'cash',     '#0f766e'),
    (2, 'إنستاباي',     'e_wallet', '#7c3aed'),
    (3, 'فودافون كاش',  'e_wallet', '#dc2626'),
    (4, 'فوري',        'e_wallet', '#ca8a04')
  ) AS v (ord, name, type, color)
 WHERE NOT EXISTS (SELECT 1 FROM wallets)
 ORDER BY v.ord;

-- ------------------------------------------------------------------ seed: income sources

UPDATE income_sources SET name = 'مرتب' WHERE name = 'راتب' AND NOT is_system;

INSERT INTO income_sources (name, type)
SELECT v.name, v.type
  FROM (VALUES (1, 'مرتب', 'salary'), (2, 'فريلانس', 'freelance'), (3, 'من الأهل', 'family'), (4, 'أخرى', 'other'))
       AS v (ord, name, type)
 WHERE NOT EXISTS (
   SELECT 1 FROM income_sources s
    WHERE normalize_name(s.name) = normalize_name(v.name) AND s.status <> 'archived')
 ORDER BY v.ord;
`,
};
