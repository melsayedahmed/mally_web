import type { Migration } from './types';

/**
 * Market index history (EGX30, EGX70 EWI): the existing per-day closes keep
 * every value as first stored, and gain what the provider reports with them.
 *
 * market_benchmark_closes already holds one close per index, provider and
 * trading day (shared reference data, written only by the server's refresh
 * job; the app role can only read it). Added, all optional so every existing
 * row stays valid as it is:
 * - open / high / low, only when the provider supplies them (and consistent
 *   with the close);
 * - verification: 'unverified' as first stored, 'confirmed' when a later
 *   refresh returned the same close, 'conflict' when it returned another
 *   value — that value is kept in conflict_close and checked_at records when;
 *   the stored close itself is never replaced.
 * A trigger enforces it: the index, provider, day and close of a stored row
 * cannot change, and open / high / low can only be filled in when missing.
 */
export const migration: Migration = {
  id: '0059_market_index_observations',
  sql: /* sql */ `
ALTER TABLE market_benchmark_closes
  ADD COLUMN open           NUMERIC(18,4) CHECK (open > 0),
  ADD COLUMN high           NUMERIC(18,4) CHECK (high > 0),
  ADD COLUMN low            NUMERIC(18,4) CHECK (low > 0),
  ADD COLUMN verification   TEXT          NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'confirmed', 'conflict')),
  ADD COLUMN checked_at     TIMESTAMPTZ,
  ADD COLUMN conflict_close NUMERIC(18,4) CHECK (conflict_close > 0),
  ADD CONSTRAINT ck_market_benchmark_closes_ohlc CHECK (
    (open IS NULL AND high IS NULL AND low IS NULL)
    OR (open IS NOT NULL AND high IS NOT NULL AND low IS NOT NULL AND low <= high AND open BETWEEN low AND high AND close BETWEEN low AND high)
  ),
  ADD CONSTRAINT ck_market_benchmark_closes_conflict CHECK ((verification = 'conflict') = (conflict_close IS NOT NULL));

CREATE FUNCTION market_benchmark_closes_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.benchmark <> OLD.benchmark OR NEW.provider <> OLD.provider OR NEW.market_date <> OLD.market_date
     OR NEW.close <> OLD.close OR NEW.retrieved_at <> OLD.retrieved_at
     OR (OLD.open IS NOT NULL AND (NEW.open, NEW.high, NEW.low) IS DISTINCT FROM (OLD.open, OLD.high, OLD.low)) THEN
    RAISE EXCEPTION 'a stored index close is kept as first recorded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_market_benchmark_closes_keep BEFORE UPDATE ON market_benchmark_closes FOR EACH ROW EXECUTE FUNCTION market_benchmark_closes_keep();
`,
};
