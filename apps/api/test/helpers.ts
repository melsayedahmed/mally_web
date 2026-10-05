import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { type Database, openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';

export interface TestContext {
  db: Database;
  app: FastifyInstance;
  get: <T = any>(url: string) => Promise<{ status: number; body: T }>;
  post: <T = any>(url: string, payload: unknown) => Promise<{ status: number; body: T }>;
  patch: <T = any>(url: string, payload: unknown) => Promise<{ status: number; body: T }>;
  del: <T = any>(url: string) => Promise<{ status: number; body: T }>;
  put: <T = any>(url: string, payload: unknown) => Promise<{ status: number; body: T }>;
  close: () => Promise<void>;
}

/**
 * Fresh database with all migrations, plus the HTTP app. In-memory PGlite by
 * default; with TEST_DATABASE_URL the same suite runs through the PostgreSQL
 * driver used in production (run files one at a time: the schema is reset
 * for every context).
 */
export async function openTestDatabase(): Promise<Database> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return openDatabase();
  const db = await openDatabase({ databaseUrl: url, poolMax: 1 });
  await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  return db;
}

export async function createTestContext(): Promise<TestContext> {
  const db = await openTestDatabase();
  await runMigrations(db);
  const app = await buildApp({ db });

  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const res = await app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };

  return {
    db,
    app,
    get: (url) => call('GET', url),
    post: (url, payload) => call('POST', url, payload),
    patch: (url, payload) => call('PATCH', url, payload),
    del: (url) => call('DELETE', url),
    put: (url, payload) => call('PUT', url, payload),
    close: async () => {
      await app.close();
      await db.close();
    },
  };
}

export async function createWallet(
  ctx: TestContext,
  name: string,
  openingBalance = '0.00',
  openingDate = '2026-01-01',
): Promise<number> {
  const res = await ctx.post('/api/wallets', { name, type: 'cash', openingBalance, openingDate });
  if (res.status !== 201) throw new Error(`createWallet failed: ${JSON.stringify(res.body)}`);
  return res.body.data.id as number;
}

export async function balanceOf(ctx: TestContext, walletId: number, asOf?: string): Promise<string> {
  const res = await ctx.get(`/api/wallets/${walletId}${asOf ? `?asOf=${asOf}` : ''}`);
  return res.body.data.balance.balance as string;
}

export async function idOf(
  ctx: TestContext,
  table: 'expense_categories' | 'income_sources' | 'wallets',
  name: string,
): Promise<number> {
  const { rows } = await ctx.db.query<{ id: number }>(`SELECT id FROM ${table} WHERE name = $1`, [name]);
  return rows[0]!.id;
}

export async function count(ctx: TestContext, table: string): Promise<number> {
  const { rows } = await ctx.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return rows[0]!.n;
}
