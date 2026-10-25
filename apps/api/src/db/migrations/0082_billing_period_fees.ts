import type { Migration } from './types';

/**
 * A monthly and an annual subscription fee, each set on its own by
 * administrators (on/off, percentage or fixed amount, value) in the one
 * billing_settings row. A purchase pays only its period's fee; each payment
 * request already keeps the fee it was charged (payment_requests.fee and
 * fee_amount), so changing a fee never alters an existing request.
 *
 * Additive: both fees start unset (no fee); no existing row changes.
 */
export const migration: Migration = {
  id: '0082_billing_period_fees',
  sql: /* sql */ `
ALTER TABLE billing_settings ADD COLUMN period_fees JSONB NOT NULL DEFAULT '{"monthly":null,"annual":null}';
`,
};
