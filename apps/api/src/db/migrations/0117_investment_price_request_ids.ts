import type { Migration } from './types';

/**
 * Safe retries of a price entry: an optional request id on each recorded price.
 *
 * The app sends one id per price it saves (the form keeps it while open). If the answer is lost (a dropped
 * connection) and the same price is sent again, the saved one is found by its id: no second record, no
 * "already recorded" error for a price that was in fact saved, nothing done twice. Unique per account, as
 * for investment transactions (0038).
 *
 * Additive: a nullable column and a partial unique index; existing prices keep no id.
 */
export const migration: Migration = {
  id: '0117_investment_price_request_ids',
  sql: /* sql */ `
ALTER TABLE investment_prices ADD COLUMN IF NOT EXISTS request_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS uq_investment_prices_request ON investment_prices (user_id, request_id) WHERE request_id IS NOT NULL;
`,
};
