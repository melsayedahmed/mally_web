import type { Migration } from './types';

/** Reference data required by the business rules (system category/source) plus sensible defaults. */
export const migration: Migration = {
  id: '0002_seed_reference_data',
  sql: /* sql */ `
INSERT INTO settings (id) VALUES (1);

INSERT INTO expense_categories (name, kind, color, is_system, sort_order) VALUES
  ('طعام وبقالة',      'essential',  '#16a34a', false, 10),
  ('سكن وإيجار',       'essential',  '#0891b2', false, 20),
  ('فواتير ومرافق',     'essential',  '#2563eb', false, 30),
  ('مواصلات',          'essential',  '#7c3aed', false, 40),
  ('صحة وعلاج',        'essential',  '#dc2626', false, 50),
  ('تعليم',            'essential',  '#ea580c', false, 60),
  ('اتصالات وإنترنت',   'essential',  '#0d9488', false, 70),
  ('ملابس',            'lifestyle',  '#db2777', false, 80),
  ('ترفيه وخروجات',     'lifestyle',  '#f59e0b', false, 90),
  ('هدايا ومناسبات',    'lifestyle',  '#e11d48', false, 100),
  ('جمعيات',           'obligation', '#9333ea', true,  110),
  ('أخرى',             'other',      '#64748b', false, 999);

INSERT INTO income_sources (name, type, is_system) VALUES
  ('راتب',             'salary',     false),
  ('عوائد الشهادات',    'investment', true);
`,
};
