import type { Migration } from './types';

/**
 * A payment method's own fee («رسوم وسيلة الدفع»): InstaPay charges its fee on a transfer from a bank account whose
 * other payments cost nothing, so the fee belongs to the way the money was sent, not only to the wallet.
 *
 * - payment_instruments.transfer_fee_*: the same rule a wallet has (0029) — enabled, method (fixed, percentage,
 *   per_unit), fixed, percent, per-unit fee and unit, unit rounding, minimum, maximum, payer — with the same check.
 *   Turned on, it is the fee of an expense, a transfer or an association installment paid with this method, in place
 *   of the wallet's rule; turned off (every existing instrument), the wallet's rule applies exactly as before.
 *
 * Additive only: new columns, off by default. No record, fee, balance or report changes; a fee already recorded
 * keeps its amount and rule (it is worked out again only when its record is edited, as before).
 */
export const migration: Migration = {
  id: '0136_instrument_fees',
  sql: /* sql */ `
ALTER TABLE payment_instruments
  ADD COLUMN transfer_fee_enabled       BOOLEAN       NOT NULL DEFAULT false,
  ADD COLUMN transfer_fee_method        TEXT          CHECK (transfer_fee_method IN ('fixed', 'percentage', 'per_unit')),
  ADD COLUMN transfer_fee_fixed         NUMERIC(14,2) CHECK (transfer_fee_fixed >= 0),
  ADD COLUMN transfer_fee_percent       NUMERIC(7,4)  CHECK (transfer_fee_percent > 0 AND transfer_fee_percent <= 100),
  ADD COLUMN transfer_fee_per_unit      NUMERIC(14,2) CHECK (transfer_fee_per_unit >= 0),
  ADD COLUMN transfer_fee_unit_amount   NUMERIC(14,2) CHECK (transfer_fee_unit_amount > 0),
  ADD COLUMN transfer_fee_unit_rounding TEXT          NOT NULL DEFAULT 'proportional' CHECK (transfer_fee_unit_rounding IN ('proportional', 'ceiling', 'floor')),
  ADD COLUMN transfer_fee_min           NUMERIC(14,2) CHECK (transfer_fee_min >= 0),
  ADD COLUMN transfer_fee_max           NUMERIC(14,2) CHECK (transfer_fee_max >= 0),
  ADD COLUMN transfer_fee_payer         TEXT          NOT NULL DEFAULT 'source' CHECK (transfer_fee_payer IN ('source', 'destination')),
  ADD CONSTRAINT chk_payment_instruments_transfer_fee CHECK (
    NOT transfer_fee_enabled OR (
      transfer_fee_method IS NOT NULL
      AND (transfer_fee_method <> 'fixed' OR transfer_fee_fixed > 0)
      AND (transfer_fee_method <> 'percentage' OR transfer_fee_percent IS NOT NULL)
      AND (transfer_fee_method <> 'per_unit' OR (transfer_fee_per_unit > 0 AND transfer_fee_unit_amount IS NOT NULL))
      AND (transfer_fee_min IS NULL OR transfer_fee_max IS NULL OR transfer_fee_min <= transfer_fee_max)
    )
  );
`,
};
