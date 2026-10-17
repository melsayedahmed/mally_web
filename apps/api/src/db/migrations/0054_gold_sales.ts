import type { Migration } from './types';

/**
 * Gold sales, per piece (owner's decision, 2026-10-17): a sale names the
 * purchase (piece) it comes from and sells all or part of its weight. Its cost
 * is that piece's cost × weight sold ÷ the piece's weight; what remains of
 * the piece keeps being valued as today (calculator / weight list by its
 * remaining weight).
 *
 * Additive only — no existing row changes:
 * - source_purchase_id: the piece a sale comes from (same account, composite
 *   foreign key; a piece with sales can't be deleted). NULL on every purchase
 *   and on any sale recorded before this migration: such a sale has no known
 *   cost, and its realized profit is reported as unavailable, never guessed.
 * - sale_fees: what was deducted from a sale (≥ 0). purchase_price keeps its
 *   meaning for the wallet ledger, "the cash that moved": paid for a buy, the
 *   net proceeds (gross − fees) for a sell. The wallet_movements view already
 *   reads it that way, so it is not redefined.
 * - request_id: a retried create returns the first record (as transfers and
 *   expenses do), so a double submission never moves a wallet twice.
 * - A trigger keeps every piece's sales within its weight, of the same karat
 *   and not dated before the purchase, whichever way a row changes (the API
 *   checks first and explains; this is the last line).
 */
export const migration: Migration = {
  id: '0054_gold_sales',
  sql: /* sql */ `
ALTER TABLE gold_transactions ADD CONSTRAINT uq_gold_transactions_user_id UNIQUE (user_id, id);

ALTER TABLE gold_transactions
  ADD COLUMN source_purchase_id INTEGER,
  ADD COLUMN sale_fees NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (sale_fees >= 0),
  ADD COLUMN request_id UUID,
  ADD CONSTRAINT fk_gold_transactions_source_purchase FOREIGN KEY (user_id, source_purchase_id) REFERENCES gold_transactions (user_id, id),
  ADD CONSTRAINT chk_gold_transactions_sale_fields CHECK (type = 'sell' OR (source_purchase_id IS NULL AND sale_fees = 0));

CREATE UNIQUE INDEX uq_gold_transactions_request ON gold_transactions (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX idx_gold_transactions_source ON gold_transactions (source_purchase_id) WHERE source_purchase_id IS NOT NULL;

COMMENT ON COLUMN gold_transactions.purchase_price IS 'Cash that moved: paid for a buy; net proceeds (gross − sale_fees) for a sell. The wallet ledger uses it as is.';
COMMENT ON COLUMN gold_transactions.source_purchase_id IS 'Sell only: the purchase (piece) sold from. NULL for purchases and for sales recorded before 0054 (cost unknown).';
COMMENT ON COLUMN gold_transactions.sale_fees IS 'Sell only: deductions from the sale (gross proceeds = purchase_price + sale_fees).';

CREATE FUNCTION assert_gold_piece_sales() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  piece RECORD;
  sold NUMERIC;
  piece_id INTEGER;
BEGIN
  -- A new purchase has no sales yet (and bulk imports insert many).
  IF TG_OP = 'INSERT' AND NEW.type = 'buy' THEN RETURN NEW; END IF;
  piece_id := CASE WHEN NEW.type = 'sell' THEN NEW.source_purchase_id ELSE NEW.id END;
  IF piece_id IS NULL THEN RETURN NEW; END IF;
  -- One piece at a time: concurrent sales of the same piece wait for each other.
  SELECT id, type, karat, weight_grams, date INTO piece FROM gold_transactions WHERE id = piece_id FOR UPDATE;
  IF NEW.type = 'sell' AND piece.type <> 'buy' THEN
    RAISE EXCEPTION 'a gold sale must come from a purchase' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM gold_transactions s WHERE s.source_purchase_id = piece.id AND (s.karat <> piece.karat OR s.date < piece.date)) THEN
    RAISE EXCEPTION 'a gold sale must have its piece''s karat and not be dated before its purchase' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(weight_grams), 0) INTO sold FROM gold_transactions WHERE source_purchase_id = piece.id;
  IF sold > piece.weight_grams THEN
    RAISE EXCEPTION 'gold sold (% g) exceeds the piece (% g)', sold, piece.weight_grams USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_gold_piece_sales AFTER INSERT OR UPDATE ON gold_transactions
  FOR EACH ROW EXECUTE FUNCTION assert_gold_piece_sales();
`,
};
