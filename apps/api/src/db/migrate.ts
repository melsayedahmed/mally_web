import { createHash } from 'node:crypto';
import type { Database, Queryable } from './client';
import { migrations as allMigrations } from './migrations';
import type { Migration } from './migrations/types';

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

const checksum = (sql: string) => createHash('sha256').update(sql).digest('hex');

/** Any constant; serializes migration runs started at the same time (e.g. two cold serverless instances). */
const MIGRATION_LOCK_KEY = 7_340_211;
const lock = (tx: Queryable) => tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);

/**
 * Apply pending migrations in order. Each migration runs in its own
 * transaction together with its bookkeeping row. Applied migrations are
 * checksummed; editing one after it ran is detected and refused.
 *
 * Every write happens under a transaction-scoped advisory lock and re-checks
 * what is applied, so concurrent runs against one database are safe: the
 * second waits, then skips what the first applied.
 */
export async function runMigrations(
  db: Database,
  migrations: readonly Migration[] = allMigrations,
): Promise<MigrationResult> {
  await db.transaction(async (tx) => {
    await lock(tx);
    await tx.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id         TEXT PRIMARY KEY,
        checksum   TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
  });

  const { rows } = await db.query<{ id: string; checksum: string }>('SELECT id, checksum FROM schema_migrations');
  const known = new Map(rows.map((r) => [r.id, r.checksum]));
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const migration of migrations) {
    const sum = checksum(migration.sql);
    const verify = (existing: string) => {
      if (existing !== sum) {
        throw new Error(`Migration ${migration.id} was modified after being applied (checksum mismatch)`);
      }
    };
    const existing = known.get(migration.id);
    if (existing) {
      verify(existing);
      result.skipped.push(migration.id);
      continue;
    }
    const applied = await db.transaction(async (tx) => {
      await lock(tx);
      const { rows: done } = await tx.query<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE id = $1', [migration.id]);
      if (done[0]) {
        verify(done[0].checksum);
        return false;
      }
      await tx.exec(migration.sql);
      await tx.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [migration.id, sum]);
      return true;
    });
    (applied ? result.applied : result.skipped).push(migration.id);
  }
  return result;
}
