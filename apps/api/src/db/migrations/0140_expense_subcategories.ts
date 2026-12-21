import type { Migration } from './types';

/**
 * «التصنيفات الفرعية»: an optional level under an expense category (مطاعم → غداء).
 *
 * Additive only — no existing figure changes:
 * - expense_subcategories: the account's subcategories of each of its categories, with an optional monthly budget
 *   (row-level security, audited, a same-account key to its category).
 *   Deleting a category deletes its subcategories; deleting a subcategory leaves its expenses in the category.
 * - expense_transactions.subcategory_id: optional. The composite key (user_id, subcategory_id, category_id) makes it
 *   impossible for an expense to point at a subcategory of another category; when the subcategory is deleted
 *   only subcategory_id is cleared (the category stays).
 * - expense_spending (the view reports and budgets read) carries the subcategory too, for a refund its
 *   expense's — the view's existing columns are unchanged.
 * - Suggested subcategories for categories with a well-known name (أكل، مواصلات، فواتير…), for every existing
 *   account and, through seed_default_subcategories(), every new one. Each account can rename or delete them.
 */
export const migration: Migration = {
  id: '0140_expense_subcategories',
  sql: /* sql */ `
CREATE TABLE expense_subcategories (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  category_id    INTEGER       NOT NULL,
  name           TEXT          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  monthly_budget NUMERIC(14,2) CHECK (monthly_budget >= 0),
  sort_order     INTEGER       NOT NULL DEFAULT 100 CHECK (sort_order >= 0),
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_expense_subcategories_id_category UNIQUE (user_id, id, category_id),
  CONSTRAINT uq_expense_subcategories_user_id UNIQUE (user_id, id),
  -- Same account as its category (a subcategory never points at another account's category).
  CONSTRAINT fk_expense_subcategories_category FOREIGN KEY (user_id, category_id) REFERENCES expense_categories (user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_expense_subcategories_name ON expense_subcategories (category_id, normalize_name(name));
CREATE INDEX idx_expense_subcategories_user ON expense_subcategories (user_id, category_id);
CREATE TRIGGER trg_expense_subcategories_audit AFTER UPDATE OR DELETE ON expense_subcategories FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_expense_subcategories_updated_at BEFORE UPDATE ON expense_subcategories FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE expense_subcategories ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_subcategories USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON expense_subcategories TO pfm_app;

ALTER TABLE expense_transactions ADD COLUMN subcategory_id INTEGER;
ALTER TABLE expense_transactions ADD CONSTRAINT fk_expense_transactions_subcategory
  FOREIGN KEY (user_id, subcategory_id, category_id) REFERENCES expense_subcategories (user_id, id, category_id) ON DELETE SET NULL (subcategory_id);
CREATE INDEX idx_expense_transactions_subcategory ON expense_transactions (subcategory_id, date) WHERE subcategory_id IS NOT NULL;

CREATE OR REPLACE VIEW expense_spending WITH (security_invoker = true) AS
  SELECT e.id, e.user_id, e.date, e.amount, e.wallet_id, e.category_id, e.created_at, false AS is_refund, e.subcategory_id
    FROM expense_transactions e
  UNION ALL
  SELECT r.id, r.user_id, r.date, -r.amount, r.wallet_id, e.category_id, r.created_at, true, e.subcategory_id
    FROM expense_refunds r JOIN expense_transactions e ON e.id = r.expense_id;
GRANT SELECT ON expense_spending TO pfm_app;

-- The suggested subcategories, by the category's (normalized) name.
CREATE FUNCTION default_subcategories() RETURNS TABLE (category TEXT, name TEXT, sort_order INTEGER)
LANGUAGE sql IMMUTABLE AS $$
  SELECT normalize_name(c), s, o FROM (VALUES
    ('أكل', 'فطار', 10), ('أكل', 'غدا', 20), ('أكل', 'عشا', 30), ('أكل', 'أكل برة', 40), ('أكل', 'حلويات', 50),
    ('مطاعم', 'فطار', 10), ('مطاعم', 'غدا', 20), ('مطاعم', 'عشا', 30), ('مطاعم', 'حلويات', 40),
    ('شرب', 'مياه', 10), ('شرب', 'عصاير', 20), ('شرب', 'مشروبات', 30),
    ('قهوة', 'كافيه', 10), ('قهوة', 'قهوة البيت', 20),
    ('مواصلات', 'تاكسي', 10), ('مواصلات', 'أوبر', 20), ('مواصلات', 'مترو', 30), ('مواصلات', 'ميكروباص', 40),
    ('فواتير', 'كهربا', 10), ('فواتير', 'مياه', 20), ('فواتير', 'غاز', 30), ('فواتير', 'نت', 40), ('فواتير', 'موبايل', 50),
    ('سوبر ماركت', 'خضار وفاكهة', 10), ('سوبر ماركت', 'لحوم وفراخ', 20), ('سوبر ماركت', 'منظفات', 30),
    ('بقالة', 'خضار وفاكهة', 10), ('بقالة', 'لحوم وفراخ', 20), ('بقالة', 'منظفات', 30),
    ('صحة', 'كشف', 10), ('صحة', 'أدوية', 20), ('صحة', 'تحاليل', 30),
    ('علاج', 'كشف', 10), ('علاج', 'أدوية', 20), ('علاج', 'تحاليل', 30),
    ('ترفيه', 'خروجات', 10), ('ترفيه', 'سينما', 20), ('ترفيه', 'اشتراكات', 30),
    ('ملابس', 'هدوم', 10), ('ملابس', 'جزم', 20),
    ('عربية', 'صيانة', 10), ('عربية', 'غسيل', 20), ('عربية', 'ركنة', 30),
    ('تعليم', 'مصاريف', 10), ('تعليم', 'كتب', 20), ('تعليم', 'كورسات', 30)
  ) AS d (c, s, o)
$$;

-- The signed-in account's suggested subcategories (a new account, after its starter categories): once per
-- category that has none yet.
CREATE FUNCTION seed_default_subcategories() RETURNS void
LANGUAGE sql AS $$
  INSERT INTO expense_subcategories (category_id, name, sort_order)
  SELECT c.id, d.name, d.sort_order
    FROM expense_categories c
    JOIN default_subcategories() d ON d.category = normalize_name(c.name)
   WHERE c.status <> 'archived'
     AND NOT EXISTS (SELECT 1 FROM expense_subcategories s WHERE s.category_id = c.id)
  ON CONFLICT DO NOTHING;
$$;
GRANT EXECUTE ON FUNCTION default_subcategories() TO pfm_app;
GRANT EXECUTE ON FUNCTION seed_default_subcategories() TO pfm_app;

-- Every existing account (run as the owner: each row gets its category's account).
INSERT INTO expense_subcategories (user_id, category_id, name, sort_order)
SELECT c.user_id, c.id, d.name, d.sort_order
  FROM expense_categories c
  JOIN default_subcategories() d ON d.category = normalize_name(c.name)
 WHERE c.status <> 'archived'
ON CONFLICT DO NOTHING;
`,
};
