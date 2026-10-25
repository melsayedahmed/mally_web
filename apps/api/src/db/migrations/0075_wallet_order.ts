import type { Migration } from './types';

/**
 * Each account's wallet order, kept in its own settings row:
 * - wallet_order: the custom order, as wallet ids. Wallets not in it (new
 *   ones, or every wallet before the user arranges them) follow in creation
 *   order, so an empty list keeps today's order exactly; ids of deleted
 *   wallets match nothing and are dropped on the next save.
 * - wallet_sort: how the wallets page sorts — the custom order, by name, or
 *   by balance. Choosing a sort never overwrites the custom order.
 * Additive: two defaulted columns on settings; no wallet row and no amount
 * is touched. Same table, so Row Level Security and the grants cover them.
 */
export const migration: Migration = {
  id: '0075_wallet_order',
  sql: /* sql */ `
ALTER TABLE settings
  ADD COLUMN wallet_order INTEGER[] NOT NULL DEFAULT '{}',
  ADD COLUMN wallet_sort  TEXT      NOT NULL DEFAULT 'custom' CHECK (wallet_sort IN ('custom', 'name', 'balance_desc', 'balance_asc'));
`,
};
