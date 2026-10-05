import type { Migration } from './types';

/**
 * Bank certificates (quarterly returns).
 *
 * - Inputs: certificate number, principal, annual rate, maturity date,
 *   duration in years (+ optional bank, funding wallet).
 * - start_date (issue date) must equal EDATE(maturity_date, −duration × 12);
 *   a check enforces it, so it can never drift from the inputs.
 * - status is no longer stored: it is derived from days remaining (engine).
 * - certificate_returns gains actual_amount; a received return is always
 *   linked to its income transaction under "عائد شهادات".
 */
export const migration: Migration = {
  id: '0008_certificates',
  sql: /* sql */ `
ALTER TABLE bank_certificates DROP CONSTRAINT chk_bank_certificates_redemption;
ALTER TABLE bank_certificates DROP COLUMN status;
ALTER TABLE bank_certificates ADD COLUMN duration_years SMALLINT NOT NULL DEFAULT 1 CHECK (duration_years BETWEEN 1 AND 30);
ALTER TABLE bank_certificates ALTER COLUMN duration_years DROP DEFAULT;
ALTER TABLE bank_certificates ALTER COLUMN bank_name DROP NOT NULL;
ALTER TABLE bank_certificates ALTER COLUMN name DROP NOT NULL;
ALTER TABLE bank_certificates ALTER COLUMN certificate_number SET NOT NULL;
ALTER TABLE bank_certificates ALTER COLUMN payout_frequency SET DEFAULT 'quarterly';
ALTER TABLE bank_certificates ADD CONSTRAINT chk_bank_certificates_issue_date
  CHECK (start_date = (maturity_date - make_interval(years => duration_years))::date);
ALTER TABLE bank_certificates ADD CONSTRAINT chk_bank_certificates_redemption
  CHECK (redemption_wallet_id IS NULL OR redeemed_date IS NOT NULL);
CREATE UNIQUE INDEX uq_bank_certificates_number ON bank_certificates (lower(btrim(certificate_number)));

ALTER TABLE certificate_returns ADD COLUMN actual_amount NUMERIC(14,2) CHECK (actual_amount > 0);
ALTER TABLE certificate_returns DROP CONSTRAINT chk_certificate_returns_received;
ALTER TABLE certificate_returns ADD CONSTRAINT chk_certificate_returns_received CHECK (
  (status = 'received') =
  (received_date IS NOT NULL AND income_transaction_id IS NOT NULL AND actual_amount IS NOT NULL)
);

-- The system income source for received returns uses the agreed label.
UPDATE income_sources SET name = 'عائد شهادات' WHERE is_system AND name = 'عوائد الشهادات';
`,
};
