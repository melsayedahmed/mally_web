import type { Migration } from './types';

/**
 * Deleting a credit card that has history. A card with no records at all is
 * still removed outright; one with purchases, payments, statements or plans
 * is marked deleted instead (deleted_at), so its expenses, transfers,
 * statements and installment schedules — and every report built on them —
 * stay exactly as they are:
 * - nothing owed or held: the card and its wallet are archived;
 * - an outstanding balance or a credit balance: the card is disabled (no new
 *   purchases; payments still accepted) and its wallet stays active, so the
 *   debt keeps counting in balances, dues and the salary plan until paid.
 * Deleted cards leave the card list and pickers and can be restored.
 * Additive: one nullable column; no existing row changes. Same table, so Row
 * Level Security and the existing grants cover it.
 */
export const migration: Migration = {
  id: '0074_credit_card_deletion',
  sql: /* sql */ `
ALTER TABLE credit_cards ADD COLUMN deleted_at TIMESTAMPTZ;
`,
};
