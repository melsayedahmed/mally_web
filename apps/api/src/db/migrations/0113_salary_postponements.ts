import type { Migration } from './types';

/**
 * Payday planner: debts in the plan, and postponing an item to the next payday.
 *
 * Debt payments (loan installments, simple debts' due dates) enter the plan from
 * the existing debts tables, computed on every read — nothing is stored for them.
 *
 * salary_postponements: an association installment, debt payment or card payment
 * the user moved to a later payday. item_key is the plan line's key
 * (a:<association>:<installment>, l:<loan installment>, s:<debt>, c:<card>:<due date>);
 * from_date its own due date, to_date the payday it is planned on now. It only
 * changes where the plan counts the item: nothing is paid or recorded, and the
 * association, debt or card is unchanged. Deleting the row undoes it.
 * Row Level Security (tenant_isolation) like every salary table. No existing
 * table, row, policy or grant changes.
 */
export const migration: Migration = {
  id: '0113_salary_postponements',
  sql: /* sql */ `
CREATE TABLE salary_postponements (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  item_key   TEXT        NOT NULL CHECK (item_key ~ '^(a:[0-9]+:[0-9]+|c:[0-9]+:[0-9]{4}-[0-9]{2}-[0-9]{2}|l:[0-9]+|s:[0-9]+)$'),
  from_date  DATE        NOT NULL,
  to_date    DATE        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_salary_postponements_item UNIQUE (user_id, item_key),
  CONSTRAINT chk_salary_postponements_span CHECK (abs(to_date - from_date) <= 62)
);
CREATE INDEX idx_salary_postponements_to ON salary_postponements (to_date);
ALTER TABLE salary_postponements ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON salary_postponements USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON salary_postponements TO pfm_app;
CREATE TRIGGER trg_salary_postponements_updated_at BEFORE UPDATE ON salary_postponements FOR EACH ROW EXECUTE FUNCTION set_updated_at();
`,
};
