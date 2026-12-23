/**
 * Multi-user isolation: user B can never see, change or delete user A's data —
 * not through any API route, not by changing ids in the URL/body/query, and
 * not even with raw SQL as the application's database role.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { databaseForUser } from '../src/db/tenant';
import { type TestContext, type TestUser, createTestContext, lastMonth, openDefaultWalletsFrom, testPhone } from './helpers';

let ctx: TestContext;
let a: TestUser;
let b: TestUser;
const A: Record<string, number> = {};
const B: Record<string, number> = {};
/** The month the seeded transactions are in: complete and past whatever today is. */
const M = lastMonth();
const monthQuery = `year=${M.year}&month=${M.month}`;

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie),
  patch: (url: string, body: unknown) => ctx.request('PATCH', url, body, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
  del: (url: string) => ctx.request('DELETE', url, undefined, u.cookie),
});

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}

/** A full set of records for one user. */
async function seedUser(u: TestUser, ids: Record<string, number>, salaryAmount: string) {
  const api = as(u);
  await openDefaultWalletsFrom(ctx, u.cookie, '2025-01-01');
  const wallets = await ok<any>(api.get('/api/wallets'));
  ids.cash = (wallets.items ?? wallets).find((w: { name: string }) => w.name === 'كاش').id;
  ids.wallet = (await ok<any>(api.post('/api/wallets', { name: 'البنك', type: 'bank', openingBalance: '50000', openingDate: '2025-01-01' }))).id;
  const sources = await ok<any>(api.get('/api/income-sources'));
  ids.source = (sources.items ?? sources).find((s: { name: string }) => s.name === 'مرتب').id;
  const categories = await ok<any>(api.get('/api/categories'));
  ids.category = (categories.items ?? categories).find((c: { name: string }) => c.name === 'أكل').id;
  ids.income = (await ok<any>(api.post('/api/income', { date: M.day(1), amount: salaryAmount, walletId: ids.wallet, incomeSourceId: ids.source }))).id;
  ids.expense = (await ok<any>(api.post('/api/expenses', { date: M.day(2), amount: '100', walletId: ids.wallet, categoryId: ids.category }))).id;
  ids.gold = (await ok<any>(api.post('/api/gold', { date: '2026-05-07', weightGrams: '5', purchasePrice: '34180', goldPricePerGram: null, walletId: ids.wallet }))).id;
  // Same certificate number for both users: numbers are unique per user only.
  ids.certificate = (await ok<any>(api.post('/api/certificates', { certificateNumber: '1', principal: '5000', annualRatePercent: '17.25', maturityDate: '2028-11-12', durationYears: 3, walletId: ids.wallet }))).id;
  ids.transfer = (await ok<any>(api.post('/api/transfers', { date: M.day(3), amount: '10', fromWalletId: ids.wallet, toWalletId: ids.cash }))).id;
  ids.loan = (await ok<any>(api.post('/api/loans', { date: M.day(4), borrowerName: 'أحمد', walletId: ids.wallet, principal: '500' }))).id;
  ids.association = (await ok<any>(api.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', myTurnNumber: 9 }))).id;
}

beforeAll(async () => {
  ctx = await createTestContext();
  a = ctx.user;
  b = await ctx.registerUser('user.b@example.com', testPhone());
  await seedUser(a, A, '8950');
  await seedUser(b, B, '20000');
});
afterAll(() => ctx.close());

describe('each user sees only their own data', () => {
  /** List endpoint → which seeded record kinds it lists. Ids are compared within a kind (ids are per table). */
  const lists: [string, string[]][] = [
    ['/api/wallets', ['cash', 'wallet']],
    [`/api/income?${monthQuery}`, ['income']],
    [`/api/expenses?${monthQuery}`, ['expense']],
    ['/api/gold', ['gold']],
    ['/api/certificates', ['certificate']],
    [`/api/transfers?${monthQuery}`, ['transfer']],
    ['/api/loans', ['loan']],
    ['/api/associations', ['association']],
  ];
  const idsIn = (body: unknown): number[] => {
    const data = (body as { data: unknown }).data as Record<string, unknown> | unknown[];
    // Plain lists, paged lists ({ items }) and overviews ({ transactions } / { certificates }).
    const items = (Array.isArray(data) ? data : (data.items ?? data.transactions ?? data.certificates ?? [])) as { id: number }[];
    return items.map((i) => i.id);
  };

  it("lists contain none of the other user's records", async () => {
    for (const [url, kinds] of lists) {
      const aIds = idsIn((await as(a).get(url)).body);
      const bIds = idsIn((await as(b).get(url)).body);
      for (const k of kinds) {
        expect(aIds, `${url} A has own ${k}`).toContain(A[k]);
        expect(aIds, `${url} A sees B's ${k}`).not.toContain(B[k]);
        expect(bIds, `${url} B sees A's ${k}`).not.toContain(A[k]);
      }
    }
  });

  it('reports and dashboard are computed from the user\'s own records', async () => {
    const ra = (await as(a).get(`/api/reports/monthly?${monthQuery}`)).body.data;
    const rb = (await as(b).get(`/api/reports/monthly?${monthQuery}`)).body.data;
    expect(JSON.stringify(ra)).toContain('8950.00');
    expect(JSON.stringify(ra)).not.toContain('20000.00');
    expect(JSON.stringify(rb)).toContain('20000.00');
    const da = JSON.stringify((await as(a).get(`/api/dashboard/overview?${monthQuery}`)).body.data);
    expect(da).not.toContain('20000.00');
    const annual = JSON.stringify((await as(a).get(`/api/reports/annual?year=${M.year}`)).body.data);
    expect(annual).not.toContain('20000.00');
    const csv = String((await as(a).get(`/api/reports/monthly/export.csv?${monthQuery}`)).body);
    expect(csv).not.toContain('20000');
  });

  it('the same names and certificate numbers can exist in two accounts', async () => {
    const certs = (await as(b).get('/api/certificates')).body.data;
    expect(JSON.stringify(certs)).toContain('"certificateNumber":"1"');
    expect((await as(b).post('/api/wallets', { name: 'البنك ٢', type: 'bank', openingBalance: '0', openingDate: '2026-01-01' })).status).toBe(201);
  });
});

describe('changing ids never reaches another user\'s records (IDOR)', () => {
  it('reading by id → 404', async () => {
    for (const url of [`/api/wallets/${B.wallet}`, `/api/income/${B.income}`, `/api/expenses/${B.expense}`, `/api/certificates/${B.certificate}`, `/api/transfers/${B.transfer}`, `/api/loans/${B.loan}`, `/api/associations/${B.association}`, `/api/wallets/${B.wallet}/statement?${monthQuery}`]) {
      expect((await as(a).get(url)).status, url).toBe(404);
    }
  });

  it('updating by id → 404 and nothing changes', async () => {
    const before = JSON.stringify((await as(b).get('/api/gold')).body);
    expect((await as(a).patch(`/api/gold/${B.gold}`, { purchasePrice: '1' })).status).toBe(404);
    expect((await as(a).patch(`/api/income/${B.income}`, { amount: '1' })).status).toBe(404);
    expect((await as(a).patch(`/api/expenses/${B.expense}`, { amount: '1' })).status).toBe(404);
    expect((await as(a).patch(`/api/wallets/${B.wallet}`, { name: 'hacked' })).status).toBe(404);
    expect((await as(a).patch(`/api/certificates/${B.certificate}`, { notes: 'x' })).status).toBe(404);
    expect(JSON.stringify((await as(b).get('/api/gold')).body)).toBe(before);
    expect((await as(b).get(`/api/income/${B.income}`)).body.data.amount).toBe('20000.00');
  });

  it('deleting by id → 404 and the record survives', async () => {
    for (const url of [`/api/gold/${B.gold}`, `/api/income/${B.income}`, `/api/expenses/${B.expense}`, `/api/certificates/${B.certificate}`, `/api/transfers/${B.transfer}`, `/api/associations/${B.association}`]) {
      expect((await as(a).del(url)).status, url).toBe(404);
    }
    expect((await as(b).get(`/api/expenses/${B.expense}`)).status).toBe(200);
    expect((await as(b).get(`/api/certificates/${B.certificate}`)).status).toBe(200);
  });

  it('using another user\'s wallet/category/source id in a request body is refused', async () => {
    const before = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_transactions')).rows[0]!.n;
    const attempts = [
      as(a).post('/api/expenses', { date: M.day(5), amount: '1', walletId: B.wallet, categoryId: A.category }),
      as(a).post('/api/expenses', { date: M.day(5), amount: '1', walletId: A.wallet, categoryId: B.category }),
      as(a).post('/api/income', { date: M.day(5), amount: '1', walletId: A.wallet, incomeSourceId: B.source }),
      as(a).post('/api/transfers', { date: M.day(5), amount: '1', fromWalletId: B.wallet, toWalletId: A.wallet }),
      as(a).post('/api/gold', { date: M.day(5), weightGrams: '1', purchasePrice: '1', walletId: B.wallet }),
      as(a).patch(`/api/expenses/${A.expense}`, { walletId: B.wallet }),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    const after = (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_transactions')).rows[0]!.n;
    expect(after).toBe(before);
    expect((await as(b).get(`/api/wallets/${B.wallet}`)).body.data.balance.balance).toBe(
      (await as(b).get(`/api/wallets/${B.wallet}`)).body.data.balance.balance,
    );
  });

  it('a client-supplied user id is ignored', async () => {
    const res = await as(a).post('/api/wallets', { name: 'محاولة', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', userId: b.id, user_id: b.id });
    expect([201, 400]).toContain(res.status);
    const { rows } = await ctx.rawDb.query<{ user_id: number }>(`SELECT user_id FROM wallets WHERE name = 'محاولة'`);
    expect(rows.every((r) => r.user_id === a.id)).toBe(true);
  });
});

describe('the database itself enforces isolation (defense in depth)', () => {
  it('as the application role, raw SQL without any WHERE sees and touches only the user\'s rows', async () => {
    const dbA = databaseForUser(ctx.rawDb, a.id);
    const { rows } = await dbA.query<{ user_id: number }>('SELECT DISTINCT user_id FROM wallets');
    expect(rows).toEqual([{ user_id: a.id }]);
    const movements = await dbA.query<{ n: number }>(`SELECT count(*)::int AS n FROM wallet_movements WHERE wallet_id = $1`, [B.wallet]);
    expect(movements.rows[0]!.n).toBe(0); // the ledger view is filtered too
    const upd = await dbA.query<{ id: number }>(`UPDATE income_transactions SET notes = 'x' RETURNING id`);
    expect(upd.rows.map((r) => r.id)).toEqual([A.income]);
    const del = await dbA.query<{ id: number }>(`DELETE FROM gold_transactions WHERE id = $1 RETURNING id`, [B.gold]);
    expect(del.rows).toEqual([]);
  });

  it('inserting a row for another user is rejected by the policy', async () => {
    const dbA = databaseForUser(ctx.rawDb, a.id);
    await expect(dbA.query(`INSERT INTO wallets (user_id, name, type, opening_balance, opening_date) VALUES ($1, 'x', 'cash', 0, '2026-01-01')`, [b.id])).rejects.toMatchObject({ code: '42501' });
  });

  it('referencing another user\'s wallet is rejected by the composite foreign key', async () => {
    const dbA = databaseForUser(ctx.rawDb, a.id);
    await expect(
      dbA.query(`INSERT INTO expense_transactions (date, amount, wallet_id, category_id) VALUES ('${M.day(5)}', 1, $1, $2)`, [B.wallet, A.category]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('the application role cannot read accounts, sessions or reset tokens', async () => {
    const dbA = databaseForUser(ctx.rawDb, a.id);
    for (const table of ['users', 'sessions', 'device_tokens', 'password_resets', 'login_attempts', 'subscriptions', 'activity_events', 'platform_wealth_snapshots', 'announcements', 'league_periods', 'email_verifications', 'security_events', 'job_runs', 'price_source_checks', 'mcp_clients', 'mcp_connections', 'mcp_auth_codes']) {
      await expect(dbA.query(`SELECT * FROM ${table}`), table).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('outside a signed-in request there is no user, so no rows', async () => {
    const { rows } = await ctx.rawDb.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT set_config('app.user_id', '', false)) s, LATERAL (SELECT 1) x`,
    );
    expect(rows[0]!.n).toBe(1);
    const anon = await ctx.rawDb.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE pfm_app');
      return tx.query<{ n: number }>('SELECT count(*)::int AS n FROM wallets');
    });
    expect(anon.rows[0]!.n).toBe(0);
  });

  it('every table with user data has row level security, a policy and a user_id owner (guards future tables)', async () => {
    const { rows } = await ctx.rawDb.query<{ table: string; rls: boolean; policies: number; has_user: boolean }>(
      `SELECT c.relname AS table, c.relrowsecurity AS rls,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
              EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_name = c.relname AND k.column_name = 'user_id') AS has_user
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'`,
    );
    // Platform tables: no user data. They are never granted to the app role, except read-only reference data:
    // the XP rules and XP milestones (configuration), the market data (exchanges, symbol list, quotes, refresh log, sync settings, index closes, headlines)
    // the bank message templates (how each bank writes its messages, read by every phone) and the app banners
    // (the administrator's home banner, read by every phone) and the automatic exchange rates (0143, fetched by the job).
    const marketTables = ['market_exchanges', 'market_securities', 'market_quotes', 'market_data_runs', 'market_settings', 'market_benchmark_closes', 'market_news', 'market_offerings', 'sms_templates', 'app_banners', 'fx_rates', 'metal_prices', 'stock_quotes'];
    const authTables = ['users', 'sessions', 'login_known_devices', 'user_mfa', 'user_mfa_recovery_codes', 'mfa_challenges', 'device_tokens', 'password_resets', 'login_attempts', 'schema_migrations', 'platform_wealth_snapshots', 'announcements', 'league_periods', 'xp_rules', 'xp_milestones', 'email_verifications', 'security_events', 'job_runs', 'stock_point_rules', 'stock_rewards_settings', 'app_updates', 'app_releases', 'billing_settings', 'coupons', 'referrals', 'admin_actions', 'mcp_clients', 'mcp_connections', 'mcp_auth_codes', 'audit_log_anchors', 'monitoring_settings', 'monitoring_samples', 'price_source_checks', ...marketTables];
    // …and the app role can only read them.
    const grants = await ctx.rawDb.query<{ t: string; p: string }>(
      `SELECT table_name AS t, privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = ANY ($1) ORDER BY 1, 2`,
      [marketTables],
    );
    expect(grants.rows).toEqual(marketTables.sort().map((t) => ({ t, p: 'SELECT' })));
    // XP milestones (thresholds and bonuses): read only; only the owner's trigger and backfill write the bonuses.
    const milestoneGrants = await ctx.rawDb.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'xp_milestones'`);
    expect(milestoneGrants.rows).toEqual([{ p: 'SELECT' }]);
    // Latest updates: platform content every account reads — read only, and row level security shows the app role published rows only.
    const updateGrants = await ctx.rawDb.query<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'app_updates'`);
    expect(updateGrants.rows).toEqual([{ p: 'SELECT' }]);
    // Referral links join two accounts: only the API (filtered to the signed-in account) reads them, never the app role.
    expect((await ctx.rawDb.query(`SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name IN ('referrals', 'admin_actions')`)).rows).toEqual([]);
    // Release records (automatic release notes) are not readable by the app role at all.
    const releaseGrants = await ctx.rawDb.query(`SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'pfm_app' AND table_name = 'app_releases'`);
    expect(releaseGrants.rows).toEqual([]);
    const updates = rows.find((r) => r.table === 'app_updates')!;
    expect(updates.rls).toBe(true);
    expect(updates.policies).toBeGreaterThan(0);
    for (const r of rows.filter((r) => !authTables.includes(r.table))) {
      expect(r, r.table).toMatchObject({ rls: true, has_user: true });
      expect(r.policies, r.table).toBeGreaterThan(0);
    }
    const view = await ctx.rawDb.query<{ opts: string[] }>(`SELECT reloptions AS opts FROM pg_class WHERE relname = 'wallet_movements'`);
    expect(view.rows[0]!.opts).toContain('security_invoker=true');
  });
});

describe('existing data migration', () => {
  it('assigns every pre-account record to one owner account and loses nothing', async () => {
    const db = await openDatabase();
    const before0013 = migrations.filter((m) => m.id < '0013');
    await runMigrations(db, before0013);
    const wallet = (await db.query<{ id: number }>(`SELECT id FROM wallets WHERE name = 'كاش'`)).rows[0]!.id;
    await db.query(`INSERT INTO gold_transactions (date, weight_grams, purchase_price, gold_price_per_gram, karat, wallet_id) VALUES ('2026-05-07', 1, 6900, NULL, 24, $1)`, [wallet]);
    await db.query(`INSERT INTO bank_certificates (certificate_number, principal, annual_rate_percent, start_date, maturity_date, duration_years) VALUES ('9', 2000, 17.25, '2025-11-12', '2028-11-12', 3)`);
    const count = async (t: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
    const before = { wallets: await count('wallets'), gold: await count('gold_transactions'), certs: await count('bank_certificates'), cats: await count('expense_categories') };

    await runMigrations(db);
    const owner = (await db.query<{ id: number; email: string; is_legacy_owner: boolean; password_hash: string | null }>('SELECT * FROM users')).rows;
    expect(owner).toHaveLength(1);
    expect(owner[0]).toMatchObject({ is_legacy_owner: true, password_hash: null });
    const after = { wallets: await count('wallets'), gold: await count('gold_transactions'), certs: await count('bank_certificates'), cats: await count('expense_categories') };
    expect(after).toEqual(before);
    for (const t of ['wallets', 'gold_transactions', 'bank_certificates', 'expense_categories', 'settings']) {
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE user_id <> $1`, [owner[0]!.id]);
      expect(rows[0]!.n, t).toBe(0);
    }
    await db.close();
  });

  it('a brand-new database starts with no accounts and no shared data', async () => {
    const db = await openDatabase();
    await runMigrations(db);
    for (const t of ['users', 'wallets', 'expense_categories', 'settings']) {
      expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, t).toBe(0);
    }
    await db.close();
  });
});

describe('deleting an account', () => {
  it('removes all of that account\'s data (with its history) and nothing of anyone else', async () => {
    const c = await ctx.registerUser('user.c@example.com', testPhone());
    const C: Record<string, number> = {};
    await seedUser(c, C, '777');
    await as(c).patch(`/api/income/${C.income}`, { amount: '778' }); // leaves audit history
    const others = async () =>
      (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM income_transactions WHERE user_id <> $1', [c.id])).rows[0]!.n;
    const before = await others();

    const { rows } = await ctx.rawDb.query<{ deleted: boolean }>('SELECT delete_user_account($1) AS deleted', [c.id]);
    expect(rows[0]!.deleted).toBe(true);
    for (const t of ['wallets', 'income_transactions', 'gold_transactions', 'bank_certificates', 'certificate_returns', 'audit_log', 'settings', 'sessions']) {
      const left = await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [c.id]);
      expect(left.rows[0]!.n, t).toBe(0);
    }
    expect(await others()).toBe(before);
    expect((await as(c).get('/api/wallets')).status).toBe(401);
    expect((await as(a).get(`/api/income/${A.income}`)).status).toBe(200);
  });

  it('a signed-in user cannot call it', async () => {
    await expect(databaseForUser(ctx.rawDb, a.id).query('SELECT delete_user_account($1)', [b.id])).rejects.toMatchObject({ code: '42501' });
  });
});
