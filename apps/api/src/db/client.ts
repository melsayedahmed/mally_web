/**
 * Database connection. Two interchangeable drivers behind one small interface:
 *
 * - PGlite — real PostgreSQL compiled to WASM, persisted to a local directory
 *   (or in memory for tests). Used for local development; no server needed.
 * - PostgreSQL over the network (`DATABASE_URL`, node-postgres). Required for
 *   serverless hosting such as Vercel, where the local filesystem is temporary
 *   and every function instance would otherwise get its own empty database.
 *
 * The SQL is plain PostgreSQL and runs unchanged on both. Both drivers return
 * identical values: NUMERIC as exact decimal strings, DATE as "YYYY-MM-DD",
 * TIMESTAMPTZ as Date instants, integers as numbers.
 *
 * Time: TIMESTAMPTZ values are stored as UTC instants regardless of session
 * settings. The session TimeZone is set to the application timezone so any
 * SQL calendar logic (current_date, ::date, date_trunc) matches the app.
 */
import { appTimeZone, isValidTimeZone } from '@pfm/shared';
import type { PoolClient } from 'pg';

export interface QueryResult<T> {
  rows: T[];
}

/** Anything that can run a query: the database itself or an open transaction. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run one or more statements without parameters (migrations, SET). */
  exec(sql: string): Promise<unknown>;
}

export interface Database extends Queryable {
  /** Run `fn` inside a transaction; any thrown error rolls everything back. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** The connection pool right now (PostgreSQL only; the embedded database has none). */
  poolStats?: () => { total: number; idle: number; waiting: number; max: number };
}

export interface DatabaseOptions {
  /** PostgreSQL connection string. Takes precedence over `dataDir`. */
  databaseUrl?: string;
  /** PGlite directory for persistent storage. Omit both for an in-memory database (tests). */
  dataDir?: string;
  /** Session timezone; defaults to the configured application timezone. */
  timeZone?: string;
  /** Maximum PostgreSQL connections per process (default 3). */
  poolMax?: number;
}

// PostgreSQL type OIDs.
const OID = { INT8: 20, NUMERIC: 1700, DATE: 1082 } as const;

/** BIGINT → number while it is exactly representable (as PGlite does), else bigint. */
function parseInt8(value: string): number | bigint {
  const n = BigInt(value);
  return n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER) ? n : Number(n);
}

const setTimeZoneSql = (timeZone: string) => `SET TIME ZONE '${timeZone.replace(/'/g, "''")}'`;

export async function openDatabase({ databaseUrl, dataDir, timeZone = appTimeZone(), poolMax = 3 }: DatabaseOptions = {}): Promise<Database> {
  if (!isValidTimeZone(timeZone)) throw new RangeError(`Invalid timezone: "${timeZone}"`);
  return databaseUrl ? openPostgres(databaseUrl, timeZone, poolMax) : openPglite(dataDir, timeZone);
}

async function openPglite(dataDir: string | undefined, timeZone: string): Promise<Database> {
  // Loaded on demand so serverless bundles that use DATABASE_URL never include it.
  const { PGlite, types } = await import('@electric-sql/pglite');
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
  await db.exec(setTimeZoneSql(timeZone));
  return db;
}

async function openPostgres(connectionString: string, timeZone: string, max: number): Promise<Database> {
  const { default: pg } = await import('pg');
  const typeParsers: Record<number, (value: string) => unknown> = {
    [OID.INT8]: parseInt8,
    [OID.NUMERIC]: (value) => value,
    [OID.DATE]: (value) => value,
  };
  const pool = new pg.Pool({
    connectionString,
    // A serverless instance serves one request at a time; keep the footprint small.
    max,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    types: {
      getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
        typeParsers[oid] ?? pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
    },
  });
  // Idle clients can be dropped by the server; log instead of crashing the process.
  pool.on('error', (err) => console.error('PostgreSQL pool error:', err.message));

  // Each new connection gets the session timezone before its first query.
  const prepared = new WeakSet<PoolClient>();
  const acquire = async (): Promise<PoolClient> => {
    const client = await pool.connect();
    if (!prepared.has(client)) {
      try {
        await client.query(setTimeZoneSql(timeZone));
      } catch (err) {
        client.release(err as Error);
        throw err;
      }
      prepared.add(client);
    }
    return client;
  };

  const asQueryable = (client: PoolClient): Queryable => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      const res = await client.query(sql, params);
      return { rows: res.rows as T[] };
    },
    // Without parameters node-postgres uses the simple protocol: several statements allowed.
    exec: (sql: string) => client.query(sql),
  });

  /** One statement on a pooled connection, outside any transaction. */
  const withClient = async <R>(fn: (q: Queryable) => Promise<R>): Promise<R> => {
    const client = await acquire();
    try {
      return await fn(asQueryable(client));
    } finally {
      client.release();
    }
  };

  const db: Database = {
    query: (sql, params) => withClient((c) => c.query(sql, params)),
    exec: (sql) => withClient((c) => c.exec(sql)),
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await acquire();
      try {
        await client.query('BEGIN');
        const result = await fn(asQueryable(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    // Idempotent, like PGlite's close().
    close: () => (pool.ended ? Promise.resolve() : pool.end()),
    poolStats: () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max }),
  };
  // Fail fast with a clear error when the URL or credentials are wrong.
  await db.query('SELECT 1');
  return db;
}

/** Run `fn` inside a database transaction; any thrown error rolls everything back. */
export function withTransaction<T>(db: Database, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
