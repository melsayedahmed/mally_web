import type { Migration } from './types';

/**
 * A transaction's note can be edited in place (additive only: no row is
 * changed). Amounts, dates, quantities, links and the stock stay immutable
 * for the app role: those are changed only by a correction (reverse + record
 * the corrected one). The previous note is kept in audit_log by the existing
 * trigger.
 */
export const migration: Migration = {
  id: '0043_investment_transaction_notes',
  sql: /* sql */ `
GRANT UPDATE (notes) ON investment_transactions TO pfm_app;
`,
};
