import type { Migration } from './types';

/**
 * EGX upgrade, phase 6 (trading journal). Additive only: one new table; transactions are never changed.
 *
 * - investment_trade_reviews: your classification of a recorded purchase or sale — its setup (breakout, pullback,
 *   long-term investment, ...) and, for a sale, why you exited — so the journal's statistics can be read by type.
 */
export const migration: Migration = {
  id: '0110_trade_reviews',
  sql: /* sql */ `
CREATE TABLE investment_trade_reviews (
  id             INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  transaction_id INTEGER     NOT NULL,
  setup          TEXT        CHECK (setup IN ('breakout', 'pullback', 'long_term', 'swing', 'dividend', 'news', 'other')),
  exit_reason    TEXT        CHECK (exit_reason IN ('target', 'stop', 'thesis_broken', 'rebalance', 'need_cash', 'time', 'emotion', 'other')),
  notes          TEXT        CHECK (length(notes) <= 1000),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_trade_reviews_transaction UNIQUE (user_id, transaction_id),
  CONSTRAINT fk_investment_trade_reviews_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES investment_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_investment_trade_reviews_some CHECK (num_nonnulls(setup, exit_reason, notes) > 0)
);
ALTER TABLE investment_trade_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON investment_trade_reviews USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_investment_trade_reviews_updated_at BEFORE UPDATE ON investment_trade_reviews FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_trade_reviews_audit AFTER UPDATE OR DELETE ON investment_trade_reviews FOR EACH ROW EXECUTE FUNCTION audit_row_change();
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_trade_reviews TO pfm_app;
`,
};
