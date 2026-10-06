import type { Migration } from './types';

/**
 * Certificates choose how often their return is paid: monthly, quarterly,
 * semi-annually, annually or once at maturity (payout_frequency, which has
 * existed since the first schema with this exact check).
 *
 * Since 0008 every certificate's figures and return schedule were quarterly
 * whatever the column held, so the column is aligned to what each existing
 * certificate actually uses. Amounts, dates and received returns are untouched.
 */
export const migration: Migration = {
  id: '0027_certificate_payout_frequency',
  sql: /* sql */ `
UPDATE bank_certificates SET payout_frequency = 'quarterly' WHERE payout_frequency <> 'quarterly';
`,
};
