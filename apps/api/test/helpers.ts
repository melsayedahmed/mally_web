import { type IsoDate, addMonths, monthOf, today, yearOf } from '@pfm/shared';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { type BuildAppOptions, buildApp } from '../src/app';
import { type Database, openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import type { Migration } from '../src/db/migrations/types';
import { databaseForUser } from '../src/db/tenant';
import type { EmailVerificationMail, Mailer, NotificationMail, PasswordResetMail } from '../src/lib/mailer';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface TestUser {
  id: number;
  email: string;
  cookie: string;
}

export interface TestContext {
  /** The test user's own data, through Row Level Security (like an API request). */
  db: Database;
  /** The whole database with the API's owner rights (setup / cross-user assertions). */
  rawDb: Database;
  /** The API's own database: rawDb, or (TEST_APP_DATABASE_URL) the non-owner login's connection. */
  appDb: Database;
  app: FastifyInstance;
  /** The signed-in user every call below acts as. */
  user: TestUser;
  /** Password-reset emails "sent" so far. */
  mail: PasswordResetMail[];
  /** Email-verification emails "sent" so far. */
  verificationMail: EmailVerificationMail[];
  /** Make verification emails fail with this error (as a provider would), or null to deliver again. */
  failVerificationMail: (error: unknown) => void;
  /** Notification emails "sent" so far. */
  notificationMail: NotificationMail[];
  get: <T = any>(url: string) => Promise<{ status: number; body: T }>;
  post: <T = any>(url: string, payload: unknown) => Promise<{ status: number; body: T }>;
  patch: <T = any>(url: string, payload: unknown) => Promise<{ status: number; body: T }>;
  del: <T = any>(url: string) => Promise<{ status: number; body: T }>;
  put: <T = any>(url: string, payload: unknown) => Promise<{ status: number; body: T }>;
  /** app.inject as the signed-in test user (raw responses: headers, CSV, …). */
  inject: (opts: InjectOptions) => Promise<LightMyRequestResponse>;
  /** Any request with an explicit cookie (or none). */
  request: <T = any>(method: Method, url: string, payload?: unknown, cookie?: string) => Promise<{ status: number; body: T; headers: Record<string, unknown> }>;
  /** Register another account (its own session cookie). */
  registerUser: (email: string, phone: string, password?: string) => Promise<TestUser>;
  close: () => Promise<void>;
}

export const TEST_PASSWORD = 'test-password-1';

/**
 * Migrations today's API needs whatever schema version a test simulates. A test that builds an
 * older schema and then seeds it through the current API (register, sign in, …) applies these
 * too, because every account query reads them. Each one only adds new tables: no existing
 * table, column, row, policy or grant changes, so the migration under test sees the same data.
 *   0103_user_avatars: account queries read the profile photo's date (auth.service USER_COLUMNS).
 * Tests that seed with SQL only use `migrations.filter(...)` and see these applied at the end.
 */
export const API_REQUIRED_MIGRATIONS: readonly string[] = ['0103_user_avatars'];

/** Every migration before `id`, plus API_REQUIRED_MIGRATIONS (in their normal order, after the others). */
export function schemaBefore(id: string): Migration[] {
  const before = migrations.filter((m) => m.id < id);
  const required = migrations.filter((m) => API_REQUIRED_MIGRATIONS.includes(m.id) && m.id >= id);
  return [...before, ...required];
}
export const TEST_CRON_SECRET = 'test-cron-secret';
let phoneSeq = 0;
/** A distinct valid Egyptian mobile number. */
export const testPhone = () => `010${String(10_000_000 + ++phoneSeq).slice(-8)}`;

/**
 * Fresh database with all migrations, plus the HTTP app. In-memory PGlite by
 * default; with TEST_DATABASE_URL the same suite runs through the PostgreSQL
 * driver used in production (run files one at a time: the schema is reset
 * for every context). poolMax > 1 (PostgreSQL only) lets requests really run
 * concurrently.
 */
export async function openTestDatabase(poolMax = 1): Promise<Database> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return openDatabase();
  const db = await openDatabase({ databaseUrl: url, poolMax });
  await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  return db;
}

export type TestContextOptions = Pick<BuildAppOptions, 'adminMinContributors' | 'adminCacheMs' | 'userCache' | 'adminMfaRequired' | 'rateLimits' | 'sessionIdleDays' | 'appUrl' | 'corsOrigin' | 'aiProvider' | 'aiLimits' | 'vapid' | 'fcm' | 'mailDailyLimit' | 'marketData' | 'production' | 'clientDates' | 'monitorDir' | 'requestMetrics'> & {
  /** Connections in the PostgreSQL pool (TEST_DATABASE_URL only). */
  poolMax?: number;
  /** false: behave like production without an email provider. */
  mailerEnabled?: boolean;
  /** Notification emails fail (an email provider that is down). */
  failNotificationMail?: boolean;
  /** The Free plan's limits apply (billing tests). Off by default: other tests create more than a Free account may. */
  planLimits?: boolean;
  /** Extra routes to register before the app starts (they go through the same hooks as the real ones). */
  beforeReady?: (app: FastifyInstance) => void;
};

export async function createTestContext({ mailerEnabled = true, failNotificationMail = false, poolMax, planLimits = false, beforeReady, ...options }: TestContextOptions = {}): Promise<TestContext> {
  const rawDb = await openTestDatabase(poolMax);
  await runMigrations(rawDb);
  if (!planLimits) await rawDb.query(`UPDATE billing_settings SET free_limits = (SELECT jsonb_object_agg(key, null) FROM jsonb_each(free_limits))`);
  const mail: PasswordResetMail[] = [];
  const verificationMail: EmailVerificationMail[] = [];
  const notificationMail: NotificationMail[] = [];
  let verificationFailure: unknown = null;
  const mailer: Mailer = {
    enabled: mailerEnabled,
    sendPasswordReset: async (m) => void mail.push(m),
    sendEmailVerification: async (m) => {
      if (verificationFailure) throw verificationFailure;
      verificationMail.push(m);
    },
    sendNotification: async (m) => {
      if (failNotificationMail) throw new Error('email provider unavailable');
      notificationMail.push(m);
    },
  };
  // TEST_APP_DATABASE_URL (PostgreSQL only): the API runs as that login — like production's mally_app, which owns
  // nothing (security audit 2026-11-29, M1) — while setup and checks keep the owner's connection (rawDb).
  const appUrl = process.env.TEST_DATABASE_URL && process.env.TEST_APP_DATABASE_URL;
  const appDb = appUrl ? await openDatabase({ databaseUrl: appUrl, poolMax: poolMax ?? 1 }) : rawDb;
  const app = await buildApp({ db: appDb, mailer, failureDelayMs: 0, adminCacheMs: 0, cronSecret: TEST_CRON_SECRET, ...options });

  const request = async (method: Method, url: string, payload?: unknown, cookie?: string) => {
    const res = await app.inject({
      method,
      url,
      ...(payload === undefined ? {} : { payload: payload as object }),
      ...(cookie ? { headers: { cookie } } : {}),
    });
    const body = res.body && res.headers['content-type']?.toString().includes('json') ? res.json() : res.body || null;
    return { status: res.statusCode, body, headers: res.headers as Record<string, unknown> };
  };

  const registerUser = async (email: string, phone: string, password = TEST_PASSWORD): Promise<TestUser> => {
    const res = await request('POST', '/api/auth/register', { email, phone, password, confirmPassword: password });
    if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    return { id: res.body.data.user.id, email, cookie };
  };

  beforeReady?.(app);
  const user = await registerUser('user.a@example.com', testPhone());
  const call = async (method: Method, url: string, payload?: unknown) => {
    const { status, body } = await request(method, url, payload, user.cookie);
    return { status, body };
  };

  return {
    db: databaseForUser(rawDb, user.id),
    rawDb,
    appDb,
    app,
    user,
    mail,
    verificationMail,
    failVerificationMail: (error) => {
      verificationFailure = error;
    },
    notificationMail,
    request,
    registerUser,
    inject: (opts) => app.inject({ ...opts, headers: { ...(opts.headers ?? {}), cookie: user.cookie } }),
    get: (url) => call('GET', url),
    post: (url, payload) => call('POST', url, payload),
    patch: (url, payload) => call('PATCH', url, payload),
    del: (url) => call('DELETE', url),
    put: (url, payload) => call('PUT', url, payload),
    close: async () => {
      await app.close();
      if (appDb !== rawDb) await appDb.close();
      await rawDb.close();
    },
  };
}

/**
 * The complete calendar month before the one the tests run in, for a scenario that needs several
 * dates in one month: every day of it is already past, whatever today is, and it is the same
 * month all through one run. `day(n)` is that month's nth day.
 */
export function lastMonth(now: IsoDate = today()): { year: number; month: number; start: IsoDate; day: (n: number) => IsoDate } {
  const start = addMonths(`${now.slice(0, 7)}-01`, -1);
  return { year: yearOf(start), month: monthOf(start), start, day: (n) => `${start.slice(0, 8)}${String(n).padStart(2, '0')}` };
}

/**
 * New accounts' default wallets open on the 1st of the current month; a scenario dated before it
 * moves their opening back to `openingDate` (balance unchanged, still 0).
 */
export async function openDefaultWalletsFrom(ctx: TestContext, cookie: string, openingDate: IsoDate): Promise<void> {
  const res = await ctx.request('GET', '/api/wallets', undefined, cookie);
  const list = (res.body.data.items ?? res.body.data) as { id: number }[];
  for (const w of list) {
    const updated = await ctx.request('PATCH', `/api/wallets/${w.id}`, { openingDate }, cookie);
    if (updated.status !== 200) throw new Error(`openDefaultWalletsFrom failed: ${JSON.stringify(updated.body)}`);
  }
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

/**
 * A wallet as it could exist from before the opening-balance rule (P1·S3): type "card", no credit card, a negative
 * opening balance. The API no longer creates one, so it is inserted directly — the database still allows a negative
 * opening balance for that type, exactly as such wallets were kept.
 */
export async function insertLegacyCardWallet(ctx: TestContext, name: string, openingBalance: string, openingDate = '2026-01-01'): Promise<number> {
  const { rows } = await ctx.rawDb.query<{ id: number }>(
    `INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, $2, 'card', $3, $4) RETURNING id`,
    [ctx.user.id, name, openingBalance, openingDate],
  );
  return rows[0]!.id;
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

/**
 * The scenario's records were entered on their own dates, not on the real day the test runs.
 * A card charge posts on the later of its date and the day it was entered (created_at), so a
 * scenario dated in the past would otherwise move to a later statement once the real calendar
 * passes its closing day. Sets created_at to each record's date and posts not-yet-billed card
 * charges on their own date. Test-only: never touches a billed charge.
 */
export async function enteredOnTheirDates(ctx: TestContext): Promise<void> {
  for (const table of ['expense_transactions', 'income_transactions', 'wallet_transfers']) {
    await ctx.rawDb.query(`UPDATE ${table} SET created_at = date::timestamptz WHERE created_at::date > date`);
  }
  await ctx.rawDb.query('UPDATE credit_card_charges SET posting_date = charge_date WHERE statement_id IS NULL AND posting_date > charge_date');
}
