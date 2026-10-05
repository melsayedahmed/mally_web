import type { Migration } from './types';

/**
 * Income planning: one expected-income figure per YEAR/MONTH.
 * Actual income is never stored — it is always SUM(income_transactions) for
 * that month. A missing row means "no plan" (لا يوجد خطة).
 */
export const migration: Migration = {
  id: '0005_monthly_income_plans',
  sql: /* sql */ `
CREATE TABLE monthly_income_plans (
  id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year            SMALLINT      NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month           SMALLINT      NOT NULL CHECK (month BETWEEN 1 AND 12),
  expected_amount NUMERIC(14,2) NOT NULL CHECK (expected_amount >= 0),
  notes           TEXT,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_monthly_income_plans_period UNIQUE (year, month)
);

CREATE TRIGGER trg_monthly_income_plans_updated_at BEFORE UPDATE ON monthly_income_plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_monthly_income_plans_audit AFTER UPDATE OR DELETE ON monthly_income_plans
  FOR EACH ROW EXECUTE FUNCTION audit_row_change();
`,
};
