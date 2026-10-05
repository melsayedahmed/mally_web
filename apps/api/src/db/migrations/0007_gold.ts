import type { Migration } from './types';

/**
 * Gold investments.
 *
 * gold_transactions stores the purchase inputs only:
 *   weight_grams, purchase_price (total paid), gold_price_per_gram (market
 *   price at purchase), karat, optional wallet.
 * Everything else — price per gram, commission per gram, commission, sale
 * value, profit — is derived by the engine, so the relationship between them
 * can never drift. (workmanship_per_gram was a stored duplicate of the
 * derived commission and is removed.)
 *
 * gold_weight_prices is the current sale-price list for predefined pieces
 * (karat + exact weight). A transaction's sale value is looked up there by
 * exact weight; no matching weight means no value — never an estimate.
 */
export const migration: Migration = {
  id: '0007_gold',
  sql: /* sql */ `
ALTER TABLE gold_transactions RENAME COLUMN total_amount TO purchase_price;
ALTER TABLE gold_transactions RENAME COLUMN price_per_gram TO gold_price_per_gram;
ALTER TABLE gold_transactions DROP COLUMN workmanship_per_gram;
ALTER TABLE gold_transactions DROP CONSTRAINT gold_transactions_total_amount_check;
ALTER TABLE gold_transactions ADD CONSTRAINT gold_transactions_purchase_price_check CHECK (purchase_price >= 0);
ALTER TABLE gold_transactions ALTER COLUMN type SET DEFAULT 'buy';
ALTER TABLE gold_transactions ALTER COLUMN karat SET DEFAULT 24;

CREATE TABLE gold_weight_prices (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  karat        SMALLINT      NOT NULL DEFAULT 24 CHECK (karat IN (18, 21, 22, 24)),
  weight_grams NUMERIC(12,3) NOT NULL CHECK (weight_grams > 0),
  sale_price   NUMERIC(14,2) NOT NULL CHECK (sale_price >= 0),
  label        TEXT,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_gold_weight_prices UNIQUE (karat, weight_grams)
);

CREATE TRIGGER trg_gold_weight_prices_updated_at BEFORE UPDATE ON gold_weight_prices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_gold_weight_prices_audit AFTER UPDATE OR DELETE ON gold_weight_prices
  FOR EACH ROW EXECUTE FUNCTION audit_row_change();
`,
};
