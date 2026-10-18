import type { Migration } from './types';

/**
 * How each certificate return was received, chosen per return (never a
 * setting of the certificate):
 *
 * - 'wallet'    — «استلام العائد وإضافته إلى محفظة»: income under "عائد
 *                 شهادات" in the chosen wallet, linked to the return (as before).
 * - 'no_wallet' — «تسجيل الاستلام بدون التأثير على المحفظة»: the return is
 *                 received (date, actual amount) with no income transaction
 *                 and no wallet movement.
 *
 * receipt_method is NULL while a return is expected. Returns received before
 * this migration keep NULL and are read as 'wallet' (each has its income);
 * no existing row is rewritten.
 */
export const migration: Migration = {
  id: '0064_certificate_return_receipt_method',
  sql: /* sql */ `
ALTER TABLE certificate_returns ADD COLUMN receipt_method TEXT CHECK (receipt_method IN ('wallet', 'no_wallet'));

ALTER TABLE certificate_returns DROP CONSTRAINT chk_certificate_returns_received;
ALTER TABLE certificate_returns ADD CONSTRAINT chk_certificate_returns_received CHECK (
  (status = 'received') =
  (received_date IS NOT NULL AND actual_amount IS NOT NULL AND (income_transaction_id IS NOT NULL OR receipt_method = 'no_wallet'))
);
-- A no-wallet receipt never has an income; a wallet receipt always has one; an expected return has no method.
ALTER TABLE certificate_returns ADD CONSTRAINT chk_certificate_returns_receipt_method CHECK (
  (receipt_method IS NULL OR status = 'received')
  AND (receipt_method IS DISTINCT FROM 'no_wallet' OR income_transaction_id IS NULL)
  AND (receipt_method IS DISTINCT FROM 'wallet' OR income_transaction_id IS NOT NULL)
);
`,
};
