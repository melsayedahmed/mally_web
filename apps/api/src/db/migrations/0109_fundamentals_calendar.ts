import type { Migration } from './types';

/**
 * EGX upgrade, phase 5 (fundamentals and calendar). Additive only: two new tables, nothing existing changes.
 *
 * - investment_fundamentals: a listed company's figures you enter from its published results, per symbol and period
 *   end — trailing-twelve-month EPS (may be negative), book value per share, dividends per share, shares outstanding.
 *   The app derives P/E, P/B and dividend yield from them and your latest price; nothing is filled in.
 * - market_calendar_events: dates you record for a symbol (general assemblies, results, dividends, disclosures) — the
 *   calendar also shows your recorded dividends and corporate actions without copying them here.
 */
export const migration: Migration = {
  id: '0109_fundamentals_calendar',
  sql: /* sql */ `
CREATE TABLE investment_fundamentals (
  id                  INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  symbol              TEXT          NOT NULL CHECK (symbol ~ '^[A-Z0-9.]{1,20}$'),
  period_end          DATE          NOT NULL,
  eps_ttm             NUMERIC(18,4),
  book_value_per_share NUMERIC(18,4) CHECK (book_value_per_share IS NULL OR book_value_per_share > -1000000),
  dividend_per_share  NUMERIC(18,4) CHECK (dividend_per_share IS NULL OR dividend_per_share >= 0),
  shares_outstanding  NUMERIC(20,0) CHECK (shares_outstanding IS NULL OR shares_outstanding > 0),
  source              TEXT          CHECK (length(source) <= 300),
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_fundamentals_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_investment_fundamentals_period UNIQUE (user_id, symbol, period_end),
  CONSTRAINT ck_investment_fundamentals_some CHECK (num_nonnulls(eps_ttm, book_value_per_share, dividend_per_share, shares_outstanding) > 0)
);

CREATE TABLE market_calendar_events (
  id         INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  symbol     TEXT        CHECK (symbol IS NULL OR symbol ~ '^[A-Z0-9.]{1,20}$'),
  kind       TEXT        NOT NULL CHECK (kind IN ('agm', 'egm', 'earnings', 'dividend', 'disclosure', 'other')),
  event_date DATE        NOT NULL,
  title      TEXT        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  notes      TEXT        CHECK (length(notes) <= 1000),
  url        TEXT        CHECK (url IS NULL OR (url ~ '^https://' AND length(url) <= 500)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_market_calendar_events_user_id UNIQUE (user_id, id)
);
CREATE INDEX idx_market_calendar_events_date ON market_calendar_events (user_id, event_date);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['investment_fundamentals', 'market_calendar_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('CREATE TRIGGER trg_%s_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_audit AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_fundamentals, market_calendar_events TO pfm_app;
`,
};
