import type { Migration } from './types';

/**
 * The Telegram community link administrators may set (billing_settings): the
 * checkout shows a «join the group» card only when one is set. An https
 * address on t.me / telegram.me (checked by the API; the database keeps it
 * to https).
 *
 * Additive: starts empty (no card); no existing row changes.
 */
export const migration: Migration = {
  id: '0083_billing_telegram_url',
  sql: /* sql */ `
ALTER TABLE billing_settings ADD COLUMN telegram_url TEXT NOT NULL DEFAULT ''
  CHECK (telegram_url = '' OR (telegram_url ~ '^https://' AND length(telegram_url) <= 300));
`,
};
