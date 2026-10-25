import type { Migration } from './types';

/**
 * Silver alongside gold (الذهب والفضة): the gold tables hold either metal.
 *
 * - metal ('gold' | 'silver', default 'gold') on purchases and sales, on the
 *   daily market prices and on the price-update history. Every existing row
 *   is gold and keeps every value it had: the column is added with its
 *   default, nothing is backfilled or recalculated.
 * - karat keeps its meaning for gold (18, 21, 22, 24) and holds the
 *   fineness for silver (999, 925, 900, 800 parts per thousand). The two sets
 *   never overlap, so the existing unique keys (one price per account, day
 *   and karat) and the piece-sale trigger (a sale has its piece's karat, so
 *   its metal) still hold as they are. A check ties each purity to its metal.
 * - The calculator and the weight-price list stay gold-only (their own karat
 *   checks are unchanged).
 * - The wallet ledger view reads gold_transactions as it did: a silver
 *   purchase or sale moves its wallet exactly like a gold one, once.
 */
export const migration: Migration = {
  id: '0076_silver',
  sql: /* sql */ `
ALTER TABLE gold_transactions ADD COLUMN metal TEXT NOT NULL DEFAULT 'gold' CHECK (metal IN ('gold', 'silver'));
ALTER TABLE gold_transactions DROP CONSTRAINT gold_transactions_karat_check;
ALTER TABLE gold_transactions ADD CONSTRAINT gold_transactions_karat_check
  CHECK ((metal = 'gold' AND karat IN (18, 21, 22, 24)) OR (metal = 'silver' AND karat IN (999, 925, 900, 800)));
CREATE INDEX idx_gold_transactions_metal ON gold_transactions (user_id, metal, date);

ALTER TABLE gold_pricing ADD COLUMN metal TEXT NOT NULL DEFAULT 'gold' CHECK (metal IN ('gold', 'silver'));
ALTER TABLE gold_pricing DROP CONSTRAINT gold_pricing_karat_check;
ALTER TABLE gold_pricing ADD CONSTRAINT gold_pricing_karat_check
  CHECK ((metal = 'gold' AND karat IN (18, 21, 22, 24)) OR (metal = 'silver' AND karat IN (999, 925, 900, 800)));

ALTER TABLE gold_price_updates ADD COLUMN metal TEXT NOT NULL DEFAULT 'gold' CHECK (metal IN ('gold', 'silver'));
ALTER TABLE gold_price_updates DROP CONSTRAINT gold_price_updates_karat_check;
ALTER TABLE gold_price_updates ADD CONSTRAINT gold_price_updates_karat_check
  CHECK ((metal = 'gold' AND karat IN (18, 21, 22, 24)) OR (metal = 'silver' AND karat IN (999, 925, 900, 800)));
`,
};
