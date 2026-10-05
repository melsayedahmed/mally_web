import { createHash } from 'node:crypto';
import type { Database } from './client';
import { migrations as allMigrations } from './migrations';
import type { Migration } from './migrations/types';

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

const checksum = (sql: string) => createHash('sha256').update(sql).digest('hex');

/**
 * Apply pending migrations in order. Each migration runs in its own
 * transaction together with its bookkeeping row. Applied migrations are
 * checksummed; editing one after it ran is detected and refused.
 */
export async function runMigrations(
  db: Database,
  migrations: readonly Migration[] = allMigrations,
): Promise<MigrationResult> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const { rows } = await db.query<{ id: string; checksum: string }>('SELECT id, checksum FROM schema_migrations');
  const applied = new Map(rows.map((r) => [r.id, r.checksum]));
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const migration of migrations) {
    const sum = checksum(migration.sql);
    const existing = applied.get(migration.id);
    if (existing) {
      if (existing !== sum) {
        throw new Error(`Migration ${migration.id} was modified after being applied (checksum mismatch)`);
      }
      result.skipped.push(migration.id);
      continue;
    }
    await db.transaction(async (tx) => {
      await tx.exec(migration.sql);
      await tx.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [migration.id, sum]);
    });
    result.applied.push(migration.id);
  }
  return result;
}
