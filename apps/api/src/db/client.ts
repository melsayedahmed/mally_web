/**
 * Database connection. Uses PGlite — real PostgreSQL compiled to WASM — so the
 * app runs with no external server while keeping genuine NUMERIC/DATE types,
 * foreign keys and transactions. The SQL is plain PostgreSQL and portable to a
 * hosted Postgres server later.
 *
 * Time: TIMESTAMPTZ values are stored as UTC instants regardless of session
 * settings. The session TimeZone is set to the application timezone so any
 * SQL calendar logic (current_date, ::date, date_trunc) matches the app.
 */
import { PGlite, type Transaction, types } from '@electric-sql/pglite';
import { appTimeZone, isValidTimeZone } from '@pfm/shared';

export type Database = PGlite;
/** Anything that can run a query: the database itself or an open transaction. */
export type Queryable = Pick<PGlite, 'query'> | Transaction;

export interface DatabaseOptions {
  /** Directory for persistent storage. Omit for an in-memory database (tests). */
  dataDir?: string;
  /** Session timezone; defaults to the configured application timezone. */
  timeZone?: string;
}

export async function openDatabase({ dataDir, timeZone = appTimeZone() }: DatabaseOptions = {}): Promise<Database> {
  if (!isValidTimeZone(timeZone)) throw new RangeError(`Invalid timezone: "${timeZone}"`);
  const db = await PGlite.create({
    ...(dataDir ? { dataDir } : {}),
    parsers: {
      // Keep exact decimal strings — never convert money to JS numbers.
      [types.NUMERIC]: (value: string) => value,
      // Keep calendar dates as ISO "YYYY-MM-DD" — no timezone shifting.
      [types.DATE]: (value: string) => value,
    },
  });
  // Validated above; SET does not accept bind parameters.
  await db.exec(`SET TIME ZONE '${timeZone.replace(/'/g, "''")}'`);
  return db;
}

/** Run `fn` inside a database transaction; any thrown error rolls everything back. */
export function withTransaction<T>(db: Database, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
