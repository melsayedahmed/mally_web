import type { Migration } from './types';

/**
 * Per-transfer fee choice ("تطبيق رسوم التحويل").
 *
 * - wallet_transfers.apply_fee: whether this operation applied the source
 *   wallet's fee rule. False = the user made this one transfer without the
 *   fee: nothing was charged and no fee expense exists (the check keeps a
 *   skipped fee at zero). The wallet's own fee settings are not involved.
 *
 * Existing data: every transfer keeps apply_fee = true — each was made under
 * "apply the wallet's rule", and its recorded fee (fee_amount, possibly
 * zero) stays exactly as it is. No amount, balance or expense changes.
 */
export const migration: Migration = {
  id: '0035_transfer_apply_fee',
  sql: /* sql */ `
ALTER TABLE wallet_transfers
  ADD COLUMN apply_fee BOOLEAN NOT NULL DEFAULT true,
  ADD CONSTRAINT chk_wallet_transfers_apply_fee CHECK (apply_fee OR (fee_amount = 0 AND fee_payer IS NULL AND fee_rule IS NULL));
`,
};
