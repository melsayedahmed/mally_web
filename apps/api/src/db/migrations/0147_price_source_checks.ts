import type { Migration } from './types';

/**
 * Price sources in the admin (2026-12-23): the last time each automatic price source was tried — exchange rates,
 * gold, silver, the world price, EGX prices, indices, the Arabic stock names and the six months of history — whether
 * it worked and, if not, why. Written by the automatic fetches (every source they try) and by the admin's «جرّب كل
 * المصادر» check (every source, nothing saved but this); read only by the admin pages.
 *
 * - price_source_checks: platform data, no user data, one row per feed and source (the latest attempt replaces it):
 *   when it was tried, ok or the error, whether that was the admin's check, the last success and the last failure,
 *   and how many failures in a row. Not granted to the app role.
 *
 * Additive only: one new table.
 */
export const migration: Migration = {
  id: '0147_price_source_checks',
  sql: /* sql */ `
CREATE TABLE price_source_checks (
  feed            TEXT        NOT NULL CHECK (feed IN ('fx', 'gold', 'silver', 'world', 'stocks', 'indices', 'stock_names', 'stock_history')),
  source          TEXT        NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  tried_at        TIMESTAMPTZ NOT NULL,
  ok              BOOLEAN     NOT NULL,
  error           TEXT        CHECK (length(error) <= 200),
  by_check        BOOLEAN     NOT NULL DEFAULT false,
  last_ok_at      TIMESTAMPTZ,
  last_failed_at  TIMESTAMPTZ,
  failures_in_row INTEGER     NOT NULL DEFAULT 0 CHECK (failures_in_row >= 0),
  PRIMARY KEY (feed, source),
  CONSTRAINT ck_price_source_checks_error CHECK (ok = (error IS NULL))
);
`,
};
