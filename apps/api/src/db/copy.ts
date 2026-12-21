/**
 * Copies every record from one database to another with identical results —
 * used once to move the local PGlite data into the hosted PostgreSQL database
 * before deploying. Both sides are migrated first, so the schemas match.
 *
 * Safety:
 * - The target must be fresh (only the rows the migrations seed) unless
 *   `replace` is set; existing hosted data is never overwritten by accident.
 * - The whole copy is one target transaction: it lands completely or not at all.
 * - Afterwards every table is compared row-for-row (count + content hash).
 */
import { type Database, type Queryable, openDatabase } from './client';
import { runMigrations } from './migrate';

export interface CopyResult {
  tables: { name: string; rows: number }[];
}

export class CopyRefusedError extends Error {
  override readonly name = 'CopyRefusedError';
}

const q = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;
const BATCH = 500;

async function tableNames(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'
      ORDER BY table_name`,
  );
  return rows.map((r) => r.name);
}

/** Parents before children, following foreign keys (deferrable ones are checked at commit instead, so they may form a cycle). */
async function insertOrder(db: Queryable, tables: string[]): Promise<string[]> {
  const { rows } = await db.query<{ child: string; parent: string }>(
    `SELECT c.relname AS child, p.relname AS parent
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_class p ON p.oid = k.confrelid
       JOIN pg_namespace n ON n.oid = k.connamespace
      WHERE k.contype = 'f' AND n.nspname = 'public' AND NOT k.condeferrable`,
  );
  const parents = new Map(tables.map((t) => [t, new Set<string>()]));
  for (const { child, parent } of rows) if (child !== parent) parents.get(child)?.add(parent);
  const ordered: string[] = [];
  const visit = (t: string, path: Set<string>) => {
    if (ordered.includes(t)) return;
    if (path.has(t)) throw new Error(`Circular foreign keys involving ${t}`);
    path.add(t);
    for (const p of parents.get(t) ?? []) visit(p, path);
    path.delete(t);
    ordered.push(t);
  };
  for (const t of tables) visit(t, new Set());
  return ordered;
}

async function rowCounts(db: Queryable, tables: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const t of tables) {
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q(t)}`);
    counts.set(t, rows[0]!.n);
  }
  return counts;
}

/** Order-independent fingerprint of a table's full content. */
async function contentHash(db: Queryable, table: string): Promise<string> {
  // Byte order (COLLATE "C"): the two sides may sort text differently (PGlite in C, a server in en_US, where "_" is ignored).
  const { rows } = await db.query<{ h: string | null }>(`SELECT md5(string_agg(t::text, '|' ORDER BY t::text COLLATE "C")) AS h FROM ${q(table)} t`);
  return rows[0]!.h ?? 'empty';
}

async function copyableColumns(db: Queryable, table: string): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER'
      ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.name);
}

export async function copyDatabase(source: Database, target: Database, { replace = false } = {}): Promise<CopyResult> {
  await runMigrations(source);
  await runMigrations(target);

  const tables = await tableNames(source);
  const targetTables = await tableNames(target);
  if (tables.join() !== targetTables.join()) throw new Error('Source and target schemas differ after migrations');

  if (!replace) {
    // A fresh target holds exactly what the migrations seed (categories, settings…).
    const fresh = await openDatabase();
    try {
      await runMigrations(fresh);
      const baseline = await rowCounts(fresh, tables);
      const current = await rowCounts(target, tables);
      const changed = tables.filter((t) => current.get(t) !== baseline.get(t));
      if (changed.length) {
        throw new CopyRefusedError(`The target database already has data (${changed.join(', ')}). Re-run with --replace to overwrite it.`);
      }
    } finally {
      await fresh.close();
    }
  }

  const order = await insertOrder(source, tables);
  const { rows: identities } = await source.query<{ table: string; column: string }>(
    `SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
      WHERE table_schema = 'public' AND is_identity = 'YES'`,
  );

  const result: CopyResult = { tables: [] };
  await target.transaction(async (tx) => {
    // TRUNCATE fires no row triggers, so no audit entries are written for the reset. The append-only audit logs
    // (migration 0123) allow it only for this copy, named for this transaction alone.
    await tx.query(`SELECT set_config('mally.database_copy', 'replace-target', true)`);
    await tx.exec(`TRUNCATE ${tables.map(q).join(', ')} RESTART IDENTITY CASCADE`);
    // Deferrable foreign keys (a cycle the insert order can't satisfy) are checked when the copy commits.
    await tx.exec('SET CONSTRAINTS ALL DEFERRED');
    for (const table of order) {
      const columns = await copyableColumns(source, table);
      const list = columns.map(q).join(', ');
      const total = (await rowCounts(source, [table])).get(table)!;
      for (let offset = 0; offset < total; offset += BATCH) {
        // PostgreSQL renders the batch as JSON text that is passed through untouched:
        // timestamps keep their microseconds and amounts their exact digits (no JS Date/number).
        const { rows } = await source.query<{ batch: string }>(
          `SELECT json_agg(s)::text AS batch FROM (SELECT ${list} FROM ${q(table)} ORDER BY 1 LIMIT ${BATCH} OFFSET ${offset}) s`,
        );
        await tx.query(
          `INSERT INTO ${q(table)} (${list}) OVERRIDING SYSTEM VALUE
           SELECT ${list} FROM json_populate_recordset(NULL::${q(table)}, $1::json)`,
          [rows[0]!.batch],
        );
      }
      result.tables.push({ name: table, rows: total });
    }
    // New records continue after the copied ids.
    for (const { table, column } of identities) {
      await tx.query(
        `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT max(${q(column)}) FROM ${q(table)}), 0) + 1, false)`,
        [q(table), column],
      );
    }
  });

  for (const table of tables) {
    const [a, b] = await Promise.all([contentHash(source, table), contentHash(target, table)]);
    if (a !== b) throw new Error(`Verification failed: table ${table} differs after the copy`);
  }
  return result;
}
