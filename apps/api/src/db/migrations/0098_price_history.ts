import type { Migration } from './types';

/**
 * Strategy Lab, part 1: imported historical prices (design: docs/investment-intelligence/strategy-lab-proposal.md
 * B1, revision 3, SQL unchanged). Per account, Row Level Security on every table:
 * - price_sources: where prices come from;
 * - price_instruments: a traded security over its listing period, delisted ones included;
 * - price_imports: an import's price details (the generic record is import_batches, dataset price_history);
 * - imported_price_bars: one daily bar exactly as imported; never updated, removed only by undoing its import.
 * Additive only: no existing table, row, trigger or grant changes. Rollback: drop the four tables (B5).
 */
export const migration: Migration = {
  id: '0098_price_history',
  sql: /* sql */ `
-- Where imported prices come from (per account).
CREATE TABLE price_sources (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind        TEXT        NOT NULL CHECK (kind IN ('exchange', 'broker', 'data_vendor', 'publication', 'other')),
  url         TEXT        CHECK (url ~ '^https://' AND length(url) <= 500),
  notes       TEXT        CHECK (length(notes) <= 500),
  archived_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_price_sources_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_price_sources_name ON price_sources (user_id, lower(btrim(name)));

-- A traded security over its listing period, including delisted ones (per account).
CREATE TABLE price_instruments (
  id             INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  exchange       TEXT        NOT NULL DEFAULT 'EGX' CHECK (exchange = 'EGX'),
  symbol         TEXT        NOT NULL CHECK (symbol ~ '^[A-Z0-9.]{1,20}$'),
  name           TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  isin           TEXT        CHECK (isin ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'),
  listed_on      DATE,
  delisted_on    DATE,
  status         TEXT        NOT NULL CHECK (status IN ('listed', 'delisted', 'unknown')),
  identity_basis TEXT        NOT NULL CHECK (identity_basis IN ('reference_list', 'user_declared')),
  identity_evidence     TEXT        NOT NULL CHECK (identity_evidence IN ('isin', 'symbol_and_period', 'symbol_only_confirmed')),
  identity_confirmed_at TIMESTAMPTZ NOT NULL,   -- when you confirmed it in an import preview
  notes          TEXT        CHECK (length(notes) <= 500),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_price_instruments_user_id UNIQUE (user_id, id),
  CONSTRAINT chk_price_instruments_period CHECK (delisted_on IS NULL OR listed_on IS NULL OR delisted_on > listed_on),
  CONSTRAINT chk_price_instruments_delisted CHECK (status <> 'delisted' OR delisted_on IS NOT NULL),
  CONSTRAINT chk_price_instruments_listed CHECK (status <> 'listed' OR delisted_on IS NULL)
);
CREATE UNIQUE INDEX uq_price_instruments_isin ON price_instruments (user_id, isin) WHERE isin IS NOT NULL;
-- The same ticker may be two companies at different times: unique per listing start
-- (overlapping periods for the same ticker are refused by the API, which can compare ranges).
CREATE UNIQUE INDEX uq_price_instruments_symbol_period ON price_instruments (user_id, symbol, coalesce(listed_on, DATE '1900-01-01'));

-- The price-specific details of one import (the generic record is import_batches, dataset 'price_history').
CREATE TABLE price_imports (
  import_batch_id INTEGER     PRIMARY KEY,
  user_id         INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  source_id       INTEGER     NOT NULL,
  mode            TEXT        NOT NULL CHECK (mode IN ('add_missing', 'correction')),
  adjustment      TEXT        NOT NULL CHECK (adjustment IN ('as_traded', 'source_adjusted')),
  date_format     TEXT        NOT NULL CHECK (date_format IN ('iso', 'ymd_slash', 'dmy', 'mdy')),
  rules_version   SMALLINT    NOT NULL CHECK (rules_version >= 1),
  calendar        JSONB       NOT NULL CHECK (jsonb_typeof(calendar) = 'object'),
  first_date      DATE        NOT NULL,
  last_date       DATE        NOT NULL,
  bars            INTEGER     NOT NULL CHECK (bars >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_price_imports_user_batch UNIQUE (user_id, import_batch_id),
  CONSTRAINT uq_price_imports_user_batch_source UNIQUE (user_id, import_batch_id, source_id),
  CONSTRAINT fk_price_imports_batch FOREIGN KEY (user_id, import_batch_id) REFERENCES import_batches (user_id, id),
  CONSTRAINT fk_price_imports_source FOREIGN KEY (user_id, source_id) REFERENCES price_sources (user_id, id),
  CONSTRAINT chk_price_imports_dates CHECK (last_date >= first_date)
);
CREATE INDEX idx_price_imports_source ON price_imports (user_id, source_id, created_at, import_batch_id);

-- One imported daily bar, exactly as the file gave it. Never updated; removed only by undoing its import.
CREATE TABLE imported_price_bars (
  id              BIGINT        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  import_batch_id INTEGER       NOT NULL,
  source_id       INTEGER       NOT NULL,
  instrument_id   INTEGER       NOT NULL,
  bar_date        DATE          NOT NULL,
  open            NUMERIC(18,4) CHECK (open > 0),
  high            NUMERIC(18,4) CHECK (high > 0),
  low             NUMERIC(18,4) CHECK (low > 0),
  close           NUMERIC(18,4) NOT NULL CHECK (close > 0),
  volume          NUMERIC(20,0) CHECK (volume >= 0),
  -- The bar's source is its import's source (composite key: they can't disagree).
  CONSTRAINT fk_imported_price_bars_import FOREIGN KEY (user_id, import_batch_id, source_id) REFERENCES price_imports (user_id, import_batch_id, source_id),
  CONSTRAINT fk_imported_price_bars_instrument FOREIGN KEY (user_id, instrument_id) REFERENCES price_instruments (user_id, id),
  -- One bar per import, instrument and day; several imports / sources may hold the same day.
  CONSTRAINT uq_imported_price_bars_batch_day UNIQUE (import_batch_id, instrument_id, bar_date),
  CONSTRAINT chk_imported_price_bars_range CHECK (
    (high IS NULL OR low IS NULL OR low <= high)
    AND (high IS NULL OR (close <= high AND (open IS NULL OR open <= high)))
    AND (low  IS NULL OR (close >= low  AND (open IS NULL OR open >= low)))
  )
);
-- Main read: one instrument's series from one source over a date range.
CREATE INDEX idx_imported_price_bars_series ON imported_price_bars (user_id, instrument_id, source_id, bar_date, import_batch_id);
CREATE INDEX idx_imported_price_bars_batch ON imported_price_bars (user_id, import_batch_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_sources', 'price_instruments', 'price_imports', 'imported_price_bars'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, DELETE ON price_sources TO pfm_app;
GRANT UPDATE (name, kind, url, notes, archived_at) ON price_sources TO pfm_app;
GRANT SELECT, INSERT, DELETE ON price_instruments TO pfm_app;
GRANT UPDATE (name, isin, listed_on, delisted_on, status, notes) ON price_instruments TO pfm_app;
GRANT SELECT, INSERT ON price_imports TO pfm_app;            -- an import's details are never edited or deleted
GRANT SELECT, INSERT, DELETE ON imported_price_bars TO pfm_app; -- no UPDATE: bars are immutable
`,
};
