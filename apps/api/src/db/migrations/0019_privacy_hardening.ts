import type { Migration } from './types';

/**
 * Isolation audit hardening (no data is changed).
 *
 * - audit_log: the app role keeps SELECT and INSERT (the audit trigger runs
 *   as the requesting user) but can no longer UPDATE or DELETE audit rows,
 *   so a user's history can't be rewritten through the app role.
 * - settings: the app role can no longer DELETE its settings row (nothing
 *   in the app deletes it; account deletion runs with the API's own rights).
 * - platform_wealth_snapshots.contributors: how many accounts had financial
 *   data when the snapshot was taken. Admin views show platform money totals
 *   only when enough accounts contribute that no individual can be inferred.
 */
export const migration: Migration = {
  id: '0019_privacy_hardening',
  sql: /* sql */ `
REVOKE UPDATE, DELETE ON audit_log FROM pfm_app;
REVOKE DELETE ON settings FROM pfm_app;
ALTER TABLE platform_wealth_snapshots ADD COLUMN contributors INTEGER;
`,
};
