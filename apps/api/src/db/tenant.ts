/**
 * Per-user database access.
 *
 * Every authenticated API request runs inside one transaction that
 *   1. sets `app.user_id` to the signed-in user (transaction-local), and
 *   2. switches to the restricted role `pfm_app` (SET LOCAL ROLE),
 * so PostgreSQL Row Level Security limits every statement to that user's
 * rows, and new rows are stamped with that user automatically (migration 0013).
 * The user id comes only from the server-side session, never from the client.
 *
 * Route and service code keeps using a plain `Database`: `tenantDb` forwards
 * to the current request's scoped transaction (AsyncLocalStorage) and refuses
 * to run outside one, so data access can't silently happen unscoped.
 * Nested `transaction()` calls become savepoints inside the request transaction.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { displayOf, withDisplay } from '../lib/display';
import type { Database, Queryable, QueryResult } from './client';

/** The restricted role user requests run as (created in migration 0013). */
export const TENANT_ROLE = 'pfm_app';

const scope = new AsyncLocalStorage<Database>();

function current(): Database {
  const db = scope.getStore();
  if (!db) throw new Error('Tenant data accessed outside an authenticated request');
  return db;
}

/** The signed-in user's database for the current request. */
export const tenantDb: Database = {
  query: <T>(sql: string, params?: unknown[]) => current().query<T>(sql, params),
  exec: (sql: string) => current().exec(sql),
  transaction: <T>(fn: (tx: Queryable) => Promise<T>) => current().transaction(fn),
  close: async () => undefined,
};

/** A transaction client as a Database: statements run one at a time; nested transactions are savepoints. */
function scoped(tx: Queryable): Database {
  let queue: Promise<unknown> = Promise.resolve();
  let savepoints = 0;
  // One connection runs one statement at a time; keep concurrent callers (Promise.all) in order.
  const serial = <R>(run: () => Promise<R>): Promise<R> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const self: Database = {
    query: <T>(sql: string, params?: unknown[]): Promise<QueryResult<T>> => serial(() => tx.query<T>(sql, params)),
    exec: (sql: string) => serial(() => tx.exec(sql)),
    async transaction<T>(fn: (inner: Queryable) => Promise<T>): Promise<T> {
      const name = `sp_${++savepoints}`;
      await self.exec(`SAVEPOINT ${name}`);
      try {
        const result = await fn(self);
        await self.exec(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (err) {
        await self.exec(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => undefined);
        throw err;
      }
    },
    close: async () => undefined,
  };
  return self;
}

/** Inside an open transaction: become `userId` (row-level security scope) as the restricted role. */
async function enterTenant(tx: Queryable, userId: number): Promise<Database> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('Invalid tenant user id');
  await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(userId)]);
  await tx.exec(`SET LOCAL ROLE ${TENANT_ROLE}`);
  return scoped(tx);
}

/**
 * Inside a transaction the API already holds (with its own rights): run `fn`
 * as `userId` under row-level security, then return to the API's rights.
 * Lets one atomic operation touch both account tables and the user's data.
 */
export async function asTenantWithin<T>(tx: Queryable, userId: number, fn: (tenant: Database) => Promise<T>): Promise<T> {
  const tenant = await enterTenant(tx, userId);
  try {
    const display = await accountDisplay(tenant);
    return await scope.run(tenant, () => withDisplay(display, () => fn(tenant)));
  } finally {
    await tx.exec('RESET ROLE');
    await tx.query(`SELECT set_config('app.user_id', '', true)`);
  }
}

/** Run `fn` as `userId`: one transaction, the user's row-level security scope, `tenantDb` bound to it. */
export function runAsTenant<T>(db: Database, userId: number, fn: (tenant: Database) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const tenant = await enterTenant(tx, userId);
    const display = await accountDisplay(tenant);
    return scope.run(tenant, () => withDisplay(display, () => fn(tenant)));
  });
}

/** The account's currency and language (jobs and other work done as the user outside a request). */
async function accountDisplay(tenant: Queryable) {
  // to_jsonb: a database before migration 0068 has no language column.
  const { rows } = await tenant.query<{ currency_code: string | null; language: string | null }>(
    "SELECT currency_code, to_jsonb(s) ->> 'language' AS language FROM settings s",
  );
  return displayOf(rows[0]);
}

const ROLLBACK = Symbol('rollback');

/**
 * A request-long tenant transaction whose outcome is decided later: the HTTP
 * layer commits when the response is about to be sent (success) and rolls
 * back on an error response, so a client never sees success for data that
 * was not saved. `run` starts the handler inside the user's scope.
 */
export interface RequestTransaction<T> {
  /** The handler's result (it runs inside the transaction and the user's scope). */
  result: Promise<T>;
  /** The user's scoped database for this request (e.g. to record an analytics event before commit). */
  db: Database;
  /** Commit (true) or roll back (false). Only the first call counts. */
  finish(commit: boolean): Promise<void>;
}

export function openRequestTransaction<T>(db: Database, userId: number, run: () => Promise<T>): Promise<RequestTransaction<T>> {
  return new Promise((resolveOpened, rejectOpened) => {
    let decide: (commit: boolean) => void = () => undefined;
    const decision = new Promise<boolean>((r) => (decide = r));
    let opened = false;
    const done = db
      .transaction(async (tx) => {
        const tenant = await enterTenant(tx, userId);
        const result = scope.run(tenant, run);
        result.catch(() => undefined); // observed by the caller
        opened = true;
        resolveOpened({
          result,
          db: tenant,
          finish(commit) {
            decide(commit);
            return done;
          },
        });
        if (!(await decision)) throw ROLLBACK;
      })
      .catch((err: unknown) => {
        if (err === ROLLBACK) return;
        if (!opened) rejectOpened(err);
        else throw err;
      });
  });
}

/**
 * A Database where every call runs in its own tenant transaction for `userId`
 * (scripts and tests that act as one user outside an HTTP request).
 */
export function databaseForUser(db: Database, userId: number): Database {
  return {
    query: <T>(sql: string, params?: unknown[]) => runAsTenant(db, userId, (t) => t.query<T>(sql, params)),
    exec: (sql: string) => runAsTenant(db, userId, (t) => t.exec(sql)),
    transaction: <T>(fn: (tx: Queryable) => Promise<T>) => runAsTenant(db, userId, (t) => fn(t)),
    close: async () => undefined,
  };
}
