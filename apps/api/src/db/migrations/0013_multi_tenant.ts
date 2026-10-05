import type { Migration } from './types';

/**
 * Multi-user accounts with database-enforced isolation.
 *
 * Accounts: users (scrypt password hashes), sessions (revocable, hashed
 * tokens) and password_resets (hashed, expiring, single-use tokens). These
 * auth tables are reachable only by the API's own login code, never from a
 * tenant (user) request.
 *
 * Isolation — every financial table gets `user_id`:
 * - DEFAULT app_user_id(): rows created in a user's request belong to that
 *   user automatically; the client can never choose the owner.
 * - Row Level Security: a policy limits SELECT/INSERT/UPDATE/DELETE to rows
 *   whose user_id is the request's user. User requests run as the
 *   restricted role `pfm_app` (not the table owner), so the policies always
 *   apply — even to a query that forgot a WHERE clause.
 * - Composite foreign keys (user_id, x_id) → parent (user_id, id): a record
 *   can only reference the same user's wallet/category/certificate…, so
 *   guessing another user's id in a request body fails in the database.
 * - Name/number uniqueness (wallet names, certificate numbers, …) is per user.
 * - The wallet_movements view runs with the caller's rights (security_invoker),
 *   so the policies apply through it too.
 *
 * Existing data: when the database already holds records, an owner account
 * is created and every existing row is assigned to it (ADD COLUMN … DEFAULT,
 * so no row is rewritten through triggers and the audit trail is unchanged).
 * The owner signs in after its credentials are set with
 * `npm run account:claim-owner`. A brand-new database starts empty; each
 * account gets its own starter categories, wallets and income sources from
 * seed_workspace() when it registers.
 */

/** Every table holding a user's data. */
const TENANT_TABLES = [
  'settings',
  'expense_categories',
  'wallets',
  'income_sources',
  'income_transactions',
  'expense_transactions',
  'wallet_transfers',
  'loans',
  'loan_repayments',
  'debts',
  'debt_repayments',
  'associations',
  'association_payments',
  'association_payouts',
  'budgets',
  'income_plans',
  'monthly_income_plans',
  'payday_plans',
  'payday_plan_items',
  'gold_transactions',
  'gold_pricing',
  'gold_weight_prices',
  'bank_certificates',
  'certificate_returns',
  'audit_log',
];

/** Tables other records point to: they get UNIQUE (user_id, id) for the composite foreign keys. */
const PARENT_TABLES = [
  'wallets',
  'expense_categories',
  'income_sources',
  'income_transactions',
  'expense_transactions',
  'loans',
  'debts',
  'associations',
  'payday_plans',
  'bank_certificates',
];

/** Tables whose rows a fresh install seeds (not user data on their own). */
const SEEDED_TABLES = ['settings', 'expense_categories', 'income_sources', 'wallets'];

const list = (names: string[]) => names.map((n) => `'${n}'`).join(', ');

export const migration: Migration = {
  id: '0013_multi_tenant',
  sql: /* sql */ `
-- ------------------------------------------------------------------ accounts

CREATE TABLE users (
  id                  INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email               TEXT        NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  phone               TEXT        CHECK (phone ~ '^\\+[0-9]{8,15}$'),
  password_hash       TEXT,
  is_legacy_owner     BOOLEAN     NOT NULL DEFAULT false,
  password_changed_at TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_users_email ON users (email);
CREATE UNIQUE INDEX uq_users_phone ON users (phone) WHERE phone IS NOT NULL;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE sessions (
  token_hash   TEXT        PRIMARY KEY,
  user_id      INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE TABLE password_resets (
  token_hash TEXT        PRIMARY KEY,
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);
CREATE INDEX idx_password_resets_user ON password_resets (user_id);

-- Throttling covers sign-in, registration and reset requests.
ALTER TABLE login_attempts ADD COLUMN kind TEXT NOT NULL DEFAULT 'login';
DROP INDEX idx_login_attempts_client;
CREATE INDEX idx_login_attempts_client ON login_attempts (kind, client, attempted_at);

-- The user a request runs for (set per transaction by the API); NULL outside one.
CREATE FUNCTION app_user_id() RETURNS INTEGER
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::integer
$$;

-- ------------------------------------------------------------------ owner of existing data

DO $$
DECLARE
  owner_id INTEGER;
  t TEXT;
  has_data BOOLEAN := false;
BEGIN
  -- Seeded tables and the audit trail (the seed migrations themselves wrote audit rows) don't count as user data.
  FOREACH t IN ARRAY ARRAY[${list(TENANT_TABLES.filter((t) => !SEEDED_TABLES.includes(t) && t !== 'audit_log'))}] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I)', t) INTO has_data;
    EXIT WHEN has_data;
  END LOOP;

  IF has_data THEN
    INSERT INTO users (email, is_legacy_owner) VALUES ('owner@pending.invalid', true) RETURNING id INTO owner_id;
  ELSE
    -- Fresh install: the global starter rows become per-account seeds instead.
    TRUNCATE ${SEEDED_TABLES.join(', ')}, audit_log RESTART IDENTITY CASCADE;
    owner_id := 0;
  END IF;

  FOREACH t IN ARRAY ARRAY[${list(TENANT_TABLES)}] LOOP
    -- A constant default fills existing rows without firing row triggers.
    EXECUTE format('ALTER TABLE %I ADD COLUMN user_id INTEGER NOT NULL DEFAULT %s', t, owner_id);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN user_id SET DEFAULT app_user_id()', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE', t, 'fk_' || t || '_user');
    EXECUTE format('CREATE INDEX %I ON %I (user_id)', 'idx_' || t || '_user', t);
  END LOOP;
END
$$;

-- ------------------------------------------------------------------ same-user references

DO $$
DECLARE
  t TEXT;
  fk RECORD;
BEGIN
  FOREACH t IN ARRAY ARRAY[${list(PARENT_TABLES)}] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I UNIQUE (user_id, id)', t, 'uq_' || t || '_user_id');
  END LOOP;

  FOR fk IN
    SELECT k.conname, c.relname AS child, p.relname AS parent, a.attname AS col, k.confdeltype
      FROM pg_constraint k
      JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_class p ON p.oid = k.confrelid
      JOIN pg_namespace n ON n.oid = k.connamespace
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
     WHERE k.contype = 'f' AND n.nspname = 'public' AND p.relname <> 'users' AND array_length(k.conkey, 1) = 1
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', fk.child, fk.conname);
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (user_id, %I) REFERENCES %I (user_id, id)%s',
      fk.child, fk.conname, fk.col, fk.parent,
      CASE fk.confdeltype WHEN 'c' THEN ' ON DELETE CASCADE' ELSE '' END);
  END LOOP;
END
$$;

-- ------------------------------------------------------------------ per-user uniqueness

ALTER TABLE settings DROP CONSTRAINT settings_pkey;
ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_id_check;
ALTER TABLE settings ADD CONSTRAINT settings_pkey PRIMARY KEY (user_id);
ALTER TABLE settings ADD CONSTRAINT settings_id_check CHECK (id = 1);

DROP INDEX uq_expense_categories_name;
CREATE UNIQUE INDEX uq_expense_categories_name ON expense_categories (user_id, normalize_name(name)) WHERE status <> 'archived';
DROP INDEX uq_wallets_name;
CREATE UNIQUE INDEX uq_wallets_name ON wallets (user_id, normalize_name(name));
DROP INDEX uq_income_sources_name;
CREATE UNIQUE INDEX uq_income_sources_name ON income_sources (user_id, normalize_name(name)) WHERE status <> 'archived';
DROP INDEX uq_bank_certificates_number;
CREATE UNIQUE INDEX uq_bank_certificates_number ON bank_certificates (user_id, lower(btrim(certificate_number)));
ALTER TABLE monthly_income_plans DROP CONSTRAINT uq_monthly_income_plans_period;
ALTER TABLE monthly_income_plans ADD CONSTRAINT uq_monthly_income_plans_period UNIQUE (user_id, year, month);
ALTER TABLE gold_pricing DROP CONSTRAINT uq_gold_pricing_date_karat;
ALTER TABLE gold_pricing ADD CONSTRAINT uq_gold_pricing_date_karat UNIQUE (user_id, date, karat);
ALTER TABLE gold_weight_prices DROP CONSTRAINT uq_gold_weight_prices;
ALTER TABLE gold_weight_prices ADD CONSTRAINT uq_gold_weight_prices UNIQUE (user_id, karat, weight_grams);

-- ------------------------------------------------------------------ audit trail keeps the owner

CREATE OR REPLACE FUNCTION audit_row_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO audit_log (user_id, table_name, row_id, action, old_data)
    VALUES (OLD.user_id, TG_TABLE_NAME, OLD.id, 'DELETE', to_jsonb(OLD));
    RETURN OLD;
  ELSE
    INSERT INTO audit_log (user_id, table_name, row_id, action, old_data, new_data)
    VALUES (NEW.user_id, TG_TABLE_NAME, NEW.id, 'UPDATE', to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- ------------------------------------------------------------------ row level security

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[${list(TENANT_TABLES)}] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END
$$;

ALTER VIEW wallet_movements SET (security_invoker = true);

-- ------------------------------------------------------------------ restricted role for user requests

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pfm_app') THEN
    CREATE ROLE pfm_app NOLOGIN;
  END IF;
END
$$;
GRANT pfm_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO pfm_app;
DO $$
DECLARE t TEXT; seq TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[${list(TENANT_TABLES)}] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pfm_app', t);
    seq := pg_get_serial_sequence(t, 'id');
    IF seq IS NOT NULL THEN EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO pfm_app', seq); END IF;
  END LOOP;
END
$$;
GRANT SELECT ON wallet_movements TO pfm_app;

-- ------------------------------------------------------------------ a new account's starter data

-- Runs inside the new user's request (as pfm_app): every row gets their user_id.
-- Same starter set a fresh install had before accounts existed.
CREATE FUNCTION seed_workspace() RETURNS void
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
$$;
GRANT EXECUTE ON FUNCTION seed_workspace() TO pfm_app;
GRANT EXECUTE ON FUNCTION app_user_id() TO pfm_app;
`,
};
