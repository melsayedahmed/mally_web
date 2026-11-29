import type { Migration } from './types';

/**
 * Freelance clients can be deleted (until now only archived).
 *
 * Deleting a client removes, in one transaction, the client and everything under it: its projects, their
 * stages, payment obligations, collections (receipts) and history (events); tag links go with their
 * client / project (ON DELETE CASCADE since 0065). A collection into a wallet takes its income record with it
 * (as a reversal already does), so that wallet's balance goes down by the amount. The service shows all of this
 * before the owner confirms, and the audit triggers of 0065 copy every deleted client, project, stage,
 * obligation and receipt into audit_log.
 *
 * Only the privilege changes: pfm_app may now DELETE these rows (row-level security still limits it to the
 * signed-in account's own). Archiving is unchanged; no table, row or other privilege changes.
 */
export const migration: Migration = {
  id: '0120_freelance_client_delete',
  sql: /* sql */ `
GRANT DELETE ON freelance_clients, freelance_projects, freelance_stages, freelance_obligations, freelance_receipts, freelance_events TO pfm_app;
`,
};
