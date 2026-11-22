import type { Migration } from './types';

/**
 * EGX follow-up: unassigned dividends, settlement days, two more price-alert rules, two more trade setups.
 * Every existing row stays exactly as it is (constraints only widen; one new column with a default).
 *
 * - investment_transactions: a cash dividend may be recorded without its stock (a broker statement often lists the
 *   cash without the company). Its stock can be set later, once: only from empty, only on a dividend that is not
 *   reversed — the amount, date and cash never change, and the audit trigger keeps the previous row.
 * - investment_portfolios.settlement_days: business days until a sale's cash is available (T+0 … T+3, default T+2).
 *   It only splits the displayed cash into "available" and "still settling"; the cash total is unchanged.
 * - investment_alerts: near_price (the price comes within a percentage of a target — your stop-loss or target) and
 *   day_move (the price moves more than a percentage from the previous recorded close).
 * - investment_trade_reviews.setup: adds ipo (subscription) and rights.
 */
export const migration: Migration = {
  id: '0111_dividends_settlement_alerts',
  sql: /* sql */ `
ALTER TABLE investment_transactions DROP CONSTRAINT chk_investment_transactions_shape;
ALTER TABLE investment_transactions ADD CONSTRAINT chk_investment_transactions_shape CHECK (
  (type IN ('buy', 'sell', 'rights_sale') AND asset_id IS NOT NULL AND quantity IS NOT NULL AND unit_price IS NOT NULL
     AND gross_amount = round(quantity * unit_price, 2))
  OR (type = 'dividend' AND quantity IS NULL AND unit_price IS NULL)
  OR (type IN ('deposit', 'withdrawal') AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('fee', 'tax') AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('subscription_payment', 'subscription_refund') AND subscription_id IS NOT NULL AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('cloud_deposit', 'cloud_withdrawal') AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0
     AND wallet_id IS NULL AND subscription_id IS NULL)
);

-- Linking an unassigned dividend to its stock: the only change asset_id may ever see.
CREATE FUNCTION guard_investment_transaction_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.asset_id IS DISTINCT FROM OLD.asset_id
     AND NOT (OLD.type = 'dividend' AND OLD.asset_id IS NULL AND NEW.asset_id IS NOT NULL AND OLD.reversed_at IS NULL AND NEW.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'only an unassigned dividend can be linked to a stock' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_investment_transactions_asset BEFORE UPDATE OF asset_id ON investment_transactions
  FOR EACH ROW EXECUTE FUNCTION guard_investment_transaction_asset();
GRANT UPDATE (asset_id) ON investment_transactions TO pfm_app;
CREATE INDEX idx_investment_transactions_unassigned ON investment_transactions (user_id, portfolio_id)
  WHERE type = 'dividend' AND asset_id IS NULL AND reversed_at IS NULL;

ALTER TABLE investment_portfolios
  ADD COLUMN settlement_days SMALLINT NOT NULL DEFAULT 2 CHECK (settlement_days BETWEEN 0 AND 3);

ALTER TABLE investment_alerts DROP CONSTRAINT investment_alerts_condition_check;
ALTER TABLE investment_alerts ADD CONSTRAINT investment_alerts_condition_check
  CHECK (condition IN ('price_above', 'price_below', 'change_up', 'change_down', 'near_price', 'day_move'));
ALTER TABLE investment_alerts DROP CONSTRAINT ck_investment_alerts_rule;
ALTER TABLE investment_alerts ADD CONSTRAINT ck_investment_alerts_rule CHECK (
  (condition IN ('price_above', 'price_below') AND target_price IS NOT NULL AND reference_price IS NULL AND change_percent IS NULL)
  OR (condition IN ('change_up', 'change_down') AND target_price IS NULL AND reference_price IS NOT NULL AND change_percent IS NOT NULL
      AND (condition = 'change_up' OR change_percent < 100))
  OR (condition = 'near_price' AND target_price IS NOT NULL AND reference_price IS NULL AND change_percent IS NOT NULL AND change_percent < 100)
  OR (condition = 'day_move' AND target_price IS NULL AND reference_price IS NULL AND change_percent IS NOT NULL AND change_percent < 100)
);

ALTER TABLE investment_trade_reviews DROP CONSTRAINT investment_trade_reviews_setup_check;
ALTER TABLE investment_trade_reviews ADD CONSTRAINT investment_trade_reviews_setup_check
  CHECK (setup IN ('breakout', 'pullback', 'long_term', 'swing', 'dividend', 'news', 'ipo', 'rights', 'other'));
`,
};
