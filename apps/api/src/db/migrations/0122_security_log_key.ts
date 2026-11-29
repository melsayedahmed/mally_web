import type { Migration } from './types';

/**
 * Which key made each security-log row's pseudonyms (security audit 2026-11-29, M3).
 *
 * The address and unknown-email hashes are HMACs. Until now production used the built-in development key, which is
 * public (it is in the source), so a hash could be reversed by trying every IPv4 address. Production now requires
 * its own SECURITY_LOG_SECRET. Every row written so far keeps its hashes and is marked "legacy"; new rows carry the
 * id of their key ("k" + 8 hex of a hash of it, never the key), so hashes of different keys are never compared by
 * mistake, and lib/security-log.ts `pseudonymsFor` finds a value under every key. No row's hashes change.
 */
export const migration: Migration = {
  id: '0122_security_log_key',
  sql: /* sql */ `
ALTER TABLE security_events ADD COLUMN hash_key TEXT NOT NULL DEFAULT 'legacy' CHECK (hash_key ~ '^(legacy|k[0-9a-f]{8})$');
ALTER TABLE security_events ALTER COLUMN hash_key DROP DEFAULT;
`,
};
