import type { Migration } from './types';

/**
 * Time Share: the maintenance of each year, kept year by year.
 *
 * A Time Share is an asset (category 'time_share'; its resort, unit, usage
 * periods and beneficiaries are the asset's details). Its purchase installments
 * use the asset payment plan (0114). Its maintenance depends on whether the
 * owner uses the unit that year (e.g. 5,000 used / 800 not used):
 *
 * asset_timeshare_years: one row per asset and year — the choice (will use /
 * won't / not decided), both amounts as they were when the year was set (so a
 * later change of the defaults never rewrites a past year), an amount typed by
 * hand, the due date, and the maintenance line of the plan that is paid like
 * any other (wallet or outside the wallets, in one or several payments).
 * Changing one year never touches another. Row Level Security and audit like
 * the other asset tables. Additive: nothing existing changes.
 */
export const migration: Migration = {
  id: '0115_timeshare_years',
  sql: /* sql */ `
CREATE TABLE asset_timeshare_years (
  id              INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id        INTEGER       NOT NULL,
  year            SMALLINT      NOT NULL CHECK (year BETWEEN 1990 AND 2200),
  will_use        BOOLEAN,
  used_amount     NUMERIC(14,2) NOT NULL CHECK (used_amount >= 0),
  unused_amount   NUMERIC(14,2) NOT NULL CHECK (unused_amount >= 0),
  override_amount NUMERIC(14,2) CHECK (override_amount >= 0),
  due_date        DATE          NOT NULL,
  line_id         INTEGER,
  notes           TEXT          CHECK (char_length(notes) <= 300),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_asset_timeshare_years UNIQUE (asset_id, year),
  CONSTRAINT fk_asset_timeshare_years_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_asset_timeshare_years_line FOREIGN KEY (user_id, line_id) REFERENCES asset_payment_lines (user_id, id) ON DELETE SET NULL (line_id)
);
ALTER TABLE asset_timeshare_years ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_timeshare_years USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_asset_timeshare_years_audit AFTER UPDATE OR DELETE ON asset_timeshare_years FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER trg_asset_timeshare_years_updated_at BEFORE UPDATE ON asset_timeshare_years FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON asset_timeshare_years TO pfm_app;
`,
};
