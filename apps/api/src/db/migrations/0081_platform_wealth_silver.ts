import type { Migration } from './types';

/**
 * Silver in the administrators' platform wealth: each day's snapshot keeps
 * silver's current value beside gold's (and in the total).
 *
 * Additive: days recorded before this migration have no silver figure
 * (NULL — they were taken without it, and their totals stay as recorded);
 * nothing is backfilled.
 */
export const migration: Migration = {
  id: '0081_platform_wealth_silver',
  sql: /* sql */ `
ALTER TABLE platform_wealth_snapshots ADD COLUMN silver NUMERIC(20,2);
`,
};
