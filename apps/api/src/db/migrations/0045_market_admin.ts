import type { Migration } from './types';

/**
 * Stock-exchange administration (additive only: no existing row is changed).
 *
 * - market_exchanges: the exchanges the catalogue may reference. Seeded with
 *   the one the app already assumed everywhere (EGX: the Egyptian Exchange,
 *   EGP, Africa/Cairo). Trading days and session hours are left empty — they
 *   are entered by an admin, never assumed.
 * - market_securities: the fixed "exchange = 'EGX'" check becomes a foreign
 *   key to market_exchanges (every existing row is EGX, which is seeded
 *   first). admin_edited_at marks names an admin corrected (the provider sync
 *   keeps them); admin_archived keeps an admin's archive through syncs.
 *   Admin-entered securities use provider 'manual'.
 * - market_settings: one row — whether the daily job refreshes provider data
 *   and how often the provider's symbol list is re-read.
 * The app role keeps read-only access to all of it; admin changes go through
 * the API's own rights and are recorded in security_events.
 */
export const migration: Migration = {
  id: '0045_market_admin',
  sql: /* sql */ `
CREATE TABLE market_exchanges (
  code          TEXT        PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{2,10}$'),
  name_ar       TEXT        NOT NULL CHECK (length(name_ar) BETWEEN 1 AND 120),
  name_en       TEXT        CHECK (length(name_en) <= 120),
  country       TEXT        CHECK (country ~ '^[A-Z]{2}$'),
  currency      TEXT        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  timezone      TEXT        CHECK (length(timezone) <= 60),
  trading_days  SMALLINT[]  NOT NULL DEFAULT '{}' CHECK (trading_days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  session_open  TIME,
  session_close TIME,
  status        TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  notes         TEXT        CHECK (length(notes) <= 500),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_market_exchanges_session CHECK ((session_open IS NULL) = (session_close IS NULL) AND (session_open IS NULL OR session_open < session_close))
);
INSERT INTO market_exchanges (code, name_ar, name_en, country, currency, timezone)
VALUES ('EGX', 'البورصة المصرية', 'The Egyptian Exchange', 'EG', 'EGP', 'Africa/Cairo');
CREATE TRIGGER trg_market_exchanges_updated_at BEFORE UPDATE ON market_exchanges FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE market_securities DROP CONSTRAINT market_securities_exchange_check;
ALTER TABLE market_securities ADD CONSTRAINT fk_market_securities_exchange FOREIGN KEY (exchange) REFERENCES market_exchanges (code);
ALTER TABLE market_securities
  ADD COLUMN admin_edited_at TIMESTAMPTZ,
  ADD COLUMN admin_archived  BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE market_settings (
  id                   BOOLEAN     PRIMARY KEY DEFAULT true CHECK (id),
  auto_refresh         BOOLEAN     NOT NULL DEFAULT true,
  symbols_refresh_days INTEGER     NOT NULL DEFAULT 7 CHECK (symbols_refresh_days BETWEEN 1 AND 90),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO market_settings DEFAULT VALUES;
CREATE TRIGGER trg_market_settings_updated_at BEFORE UPDATE ON market_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT ON market_exchanges, market_settings TO pfm_app;
`,
};
