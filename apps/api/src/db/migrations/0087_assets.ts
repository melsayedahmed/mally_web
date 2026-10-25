import type { Migration } from './types';

/**
 * Assets & properties («الأصول والممتلكات»): real estate, vehicles, business
 * projects and other owned assets, with their estimated values.
 *
 * - assets: one row per asset. category / subtype are keys the app defines
 *   (new kinds need no migration); details holds the optional fields of the
 *   kind (address, area, make and model, serial number…). current_value is
 *   the latest estimate — of the whole asset or of the user's share
 *   (value_basis); ownership_percent gives the user's part of a whole value.
 *   Sold assets keep their row (sold_on, sale_price); archived ones too.
 *   include_in_net_worth lets the user leave out an asset already counted
 *   elsewhere. A rented property may point to one of the user's income
 *   sources (read only: the rent stays ordinary income).
 * - asset_valuations: the history of estimates (date, previous and new
 *   value). Separate from transactions: an estimate never touches a wallet,
 *   income or any other record.
 *
 * Both are the user's own data (row-level security), archived rather than
 * deleted, and audited like other user tables. Additive: no existing table
 * or row changes.
 */
export const migration: Migration = {
  id: '0087_assets',
  sql: /* sql */ `
CREATE TABLE assets (
  id                   INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id              INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  category             TEXT          NOT NULL CHECK (category ~ '^[a-z_]{1,40}$'),
  subtype              TEXT          NOT NULL CHECK (subtype ~ '^[a-z_]{1,40}$'),
  name                 TEXT          NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  purchase_date        DATE,
  purchase_price       NUMERIC(14,2) CHECK (purchase_price >= 0),
  current_value        NUMERIC(14,2) NOT NULL CHECK (current_value >= 0),
  value_basis          TEXT          NOT NULL DEFAULT 'whole' CHECK (value_basis IN ('whole', 'share')),
  ownership_percent    NUMERIC(5,2)  NOT NULL DEFAULT 100 CHECK (ownership_percent > 0 AND ownership_percent <= 100),
  status               TEXT          NOT NULL DEFAULT 'owned' CHECK (status IN ('owned', 'sold', 'archived')),
  sold_on              DATE,
  sale_price           NUMERIC(14,2) CHECK (sale_price >= 0),
  include_in_net_worth BOOLEAN       NOT NULL DEFAULT true,
  income_source_id     INTEGER,
  details              JSONB         NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  notes                TEXT          CHECK (char_length(notes) <= 2000),
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_assets_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_assets_income_source FOREIGN KEY (user_id, income_source_id) REFERENCES income_sources (user_id, id),
  CONSTRAINT ck_assets_sale CHECK ((status = 'sold') = (sold_on IS NOT NULL) AND (sale_price IS NULL OR status = 'sold'))
);
CREATE INDEX idx_assets_user ON assets (user_id, status);

CREATE TABLE asset_valuations (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  asset_id       INTEGER       NOT NULL,
  valued_on      DATE          NOT NULL,
  previous_value NUMERIC(14,2) CHECK (previous_value >= 0),
  new_value      NUMERIC(14,2) NOT NULL CHECK (new_value >= 0),
  note           TEXT          CHECK (char_length(note) <= 500),
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_asset_valuations_asset FOREIGN KEY (user_id, asset_id) REFERENCES assets (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_asset_valuations_asset ON asset_valuations (asset_id, valued_on, id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['assets', 'asset_valuations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_audit AFTER UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
  END LOOP;
END $$;
CREATE TRIGGER trg_assets_updated_at BEFORE UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Assets are archived or marked sold, never deleted; valuations are history (added, never changed).
GRANT SELECT, INSERT, UPDATE ON assets TO pfm_app;
GRANT SELECT, INSERT ON asset_valuations TO pfm_app;
`,
};
