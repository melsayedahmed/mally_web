import type { Migration } from './types';

/**
 * «تصفير الإيرادات»: a reporting baseline for the administrators' revenue
 * figures (billing_settings.revenue_since). Revenue counts the approved
 * payment requests reviewed after it; null = since the beginning.
 *
 * A report setting only: no payment request, plan or account is changed or
 * deleted by a reset, and every other figure (accounts, requests, approvals)
 * is still counted from all records.
 *
 * Additive: starts null (revenue as before); no existing row changes.
 */
export const migration: Migration = {
  id: '0084_billing_revenue_baseline',
  sql: /* sql */ `
ALTER TABLE billing_settings ADD COLUMN revenue_since TIMESTAMPTZ;
`,
};
