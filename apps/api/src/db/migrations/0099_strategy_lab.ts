import type { Migration } from './types';

/**
 * Strategy Lab, part 2: strategies and saved backtests (design: strategy-lab-proposal.md B2, revision 3, SQL
 * unchanged). Depends on 0098_price_history. An experiment is immutable apart from its name and notes, and
 * keeps the imports it used (strategy_experiment_sources), so those can't be undone while it exists.
 * Additive only. Rollback: drop the three tables (B5).
 */
export const migration: Migration = {
  id: '0099_strategy_lab',
  sql: /* sql */ `
-- A strategy: its rules as a versioned JSON definition (validated by the API with a strict schema).
CREATE TABLE strategies (
  id                 INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name               TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description        TEXT        CHECK (length(description) <= 500),
  definition         JSONB       NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND pg_column_size(definition) <= 32768),
  definition_version SMALLINT    NOT NULL CHECK (definition_version >= 1),
  revision           INTEGER     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  archived_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_strategies_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_strategies_name ON strategies (user_id, lower(btrim(name))) WHERE archived_at IS NULL;
CREATE INDEX idx_strategies_user_updated ON strategies (user_id, updated_at DESC, id DESC);

-- A saved backtest: an immutable record of exactly what ran, on what, and what came out.
CREATE TABLE strategy_experiments (
  id                      INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                 INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  strategy_id             INTEGER     NOT NULL,
  strategy_revision       INTEGER     NOT NULL CHECK (strategy_revision >= 1),
  strategy_snapshot       JSONB       NOT NULL CHECK (jsonb_typeof(strategy_snapshot) = 'object' AND pg_column_size(strategy_snapshot) <= 32768),
  name                    TEXT        CHECK (length(name) <= 120),
  notes                   TEXT        CHECK (length(notes) <= 500),
  -- What it ran on
  data_source             TEXT        NOT NULL CHECK (data_source IN ('imported', 'provider')),
  source_id               INTEGER,
  provider_id             TEXT        CHECK (provider_id ~ '^[a-z0-9_]{1,30}$'),
  instruments             JSONB       NOT NULL CHECK (jsonb_typeof(instruments) = 'array' AND jsonb_array_length(instruments) BETWEEN 1 AND 50),
  period_from             DATE        NOT NULL,
  period_to               DATE        NOT NULL,
  split_date              DATE,
  assumptions             JSONB       NOT NULL CHECK (jsonb_typeof(assumptions) = 'object'),
  calendar                JSONB       NOT NULL CHECK (jsonb_typeof(calendar) = 'object'),
  adjustments             JSONB       NOT NULL CHECK (jsonb_typeof(adjustments) = 'array'),
  data_coverage           JSONB       NOT NULL CHECK (jsonb_typeof(data_coverage) = 'object'),
  data_as_of              TIMESTAMPTZ NOT NULL,
  price_basis             TEXT        NOT NULL CHECK (price_basis IN ('as_traded_app_adjusted', 'source_adjusted')),
  adjustment_rule_version SMALLINT    NOT NULL CHECK (adjustment_rule_version >= 1),
  -- How it ran
  engine_version          TEXT        NOT NULL CHECK (engine_version ~ '^[0-9]+\\.[0-9]+\\.[0-9]+$'),
  data_rules_version      SMALLINT    NOT NULL CHECK (data_rules_version >= 1),
  resolution_rule_version SMALLINT    NOT NULL CHECK (resolution_rule_version >= 1),
  -- Integrity seals (SHA-256, hex)
  input_hash              TEXT        NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  data_fingerprint        TEXT        NOT NULL CHECK (data_fingerprint ~ '^[0-9a-f]{64}$'),
  result_hash             TEXT        NOT NULL CHECK (result_hash ~ '^[0-9a-f]{64}$'),
  -- What came out
  status                  TEXT        NOT NULL CHECK (status IN ('completed', 'insufficient_data')),
  results                 JSONB       NOT NULL CHECK (jsonb_typeof(results) = 'object' AND pg_column_size(results) <= 2097152),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_strategy_experiments_user_id UNIQUE (user_id, id),
  CONSTRAINT chk_strategy_experiments_period CHECK (period_to > period_from),
  CONSTRAINT chk_strategy_experiments_split CHECK (split_date IS NULL OR (split_date > period_from AND split_date <= period_to)),
  CONSTRAINT chk_strategy_experiments_source CHECK (
    (data_source = 'imported' AND source_id IS NOT NULL AND provider_id IS NULL)
    OR (data_source = 'provider' AND source_id IS NULL AND provider_id IS NOT NULL)
  ),
  -- An experiment keeps its strategy and its source: those can be archived, not deleted, while it exists.
  CONSTRAINT fk_strategy_experiments_strategy FOREIGN KEY (user_id, strategy_id) REFERENCES strategies (user_id, id),
  CONSTRAINT fk_strategy_experiments_source FOREIGN KEY (user_id, source_id) REFERENCES price_sources (user_id, id)
);
CREATE INDEX idx_strategy_experiments_user_created ON strategy_experiments (user_id, created_at DESC, id DESC);
CREATE INDEX idx_strategy_experiments_strategy ON strategy_experiments (user_id, strategy_id);
CREATE INDEX idx_strategy_experiments_source ON strategy_experiments (user_id, source_id) WHERE source_id IS NOT NULL;

-- Every import an experiment's data was resolved from (blocks undoing any of them while it exists).
CREATE TABLE strategy_experiment_sources (
  user_id         INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  experiment_id   INTEGER NOT NULL,
  import_batch_id INTEGER NOT NULL,
  PRIMARY KEY (experiment_id, import_batch_id),
  CONSTRAINT fk_strategy_experiment_sources_experiment FOREIGN KEY (user_id, experiment_id) REFERENCES strategy_experiments (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_strategy_experiment_sources_import FOREIGN KEY (user_id, import_batch_id) REFERENCES price_imports (user_id, import_batch_id)
);
CREATE INDEX idx_strategy_experiment_sources_import ON strategy_experiment_sources (user_id, import_batch_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['strategies', 'strategy_experiments', 'strategy_experiment_sources'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE, DELETE ON strategies TO pfm_app;
GRANT SELECT, INSERT, DELETE ON strategy_experiments TO pfm_app;
GRANT UPDATE (name, notes) ON strategy_experiments TO pfm_app;   -- what ran and what came out never change
GRANT SELECT, INSERT ON strategy_experiment_sources TO pfm_app;  -- removed only with its experiment
`,
};
