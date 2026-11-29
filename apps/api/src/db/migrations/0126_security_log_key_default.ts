import type { Migration } from './types';

/**
 * security_events.hash_key defaults to 'legacy' again (security review 2026-11-29, rollback safety).
 *
 * 0122 left the column NOT NULL without a default, so the release before it (which inserts security events without
 * hash_key) would fail every sign-in if production ever had to roll back to it after the migration. That release
 * hashes with the legacy key, so 'legacy' is exactly right for its rows. The current code always names the key it
 * used (lib/security-log.ts, the only writer), so the default never labels a row hashed with a configured key.
 */
export const migration: Migration = {
  id: '0126_security_log_key_default',
  sql: /* sql */ `
ALTER TABLE security_events ALTER COLUMN hash_key SET DEFAULT 'legacy';
`,
};
