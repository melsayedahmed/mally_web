/**
 * Admin dashboard: access control, correctness of the platform aggregates
 * (checked against each user's own figures), privacy of what is returned,
 * and that user-level isolation is unchanged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CRON_SECRET, type TestContext, type TestUser, createTestContext, lastMonth, openDefaultWalletsFrom, testPhone } from './helpers';
import { TEST_PASSWORD as PASSWORD_FOR_PHONE } from './helpers';

let ctx: TestContext;
let adminUser: TestUser;
let a: TestUser;
let b: TestUser;
const A: Record<string, number> = {};
const B: Record<string, number> = {};
/** The month the scenario's transactions are in: complete and past whatever today is. */
const M = lastMonth();
const monthQuery = `year=${M.year}&month=${M.month}`;

const as = (u: TestUser | null) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u?.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u?.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u?.cookie),
  patch: (url: string, body: unknown) => ctx.request('PATCH', url, body, u?.cookie),
});

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}

const sum = (...values: string[]) => values.reduce((s, v) => s + Math.round(Number(v) * 100), 0);
const cents = (v: string) => Math.round(Number(v) * 100);

async function walletId(u: TestUser, name: string) {
  const list = await ok<any>(as(u).get('/api/wallets'));
  return (list.items ?? list).find((w: { name: string }) => w.name === name).id as number;
}

beforeAll(async () => {
  // Totals are checked for correctness with 3 accounts; the privacy threshold itself is tested in isolation.test.ts.
  ctx = await createTestContext({ adminMinContributors: 1 });
  adminUser = ctx.user;
  // Only the database can make an administrator (no API sets roles).
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [adminUser.id]);
  a = await ctx.registerUser('a@example.com', testPhone());
  b = await ctx.registerUser('b@example.com', testPhone());

  for (const [u, ids, salary] of [
    [a, A, '10000'],
    [b, B, '4000'],
  ] as const) {
    await openDefaultWalletsFrom(ctx, u.cookie, '2025-01-01');
    ids.cash = await walletId(u, 'كاش');
    ids.bank = (await ok<any>(as(u).post('/api/wallets', { name: 'بنك', type: 'bank', openingBalance: '50000', openingDate: '2025-01-01' }))).id;
    const sources = await ok<any>(as(u).get('/api/income-sources'));
    const source = (sources.items ?? sources).find((s: { name: string }) => s.name === 'مرتب').id;
    const cats = await ok<any>(as(u).get('/api/categories'));
    const food = (cats.items ?? cats).find((c: { name: string }) => c.name === 'أكل').id;
    await ok(as(u).post('/api/income', { date: M.day(1), amount: salary, walletId: ids.bank, incomeSourceId: source }));
    await ok(as(u).post('/api/expenses', { date: M.day(2), amount: '250.50', walletId: ids.bank, categoryId: food }));
    await ok(as(u).post('/api/transfers', { date: M.day(3), amount: '1000', fromWalletId: ids.bank, toWalletId: ids.cash }));
  }
  // Only A has gold (one valued purchase, one without a weight price) and a certificate.
  await ok(as(a).post('/api/gold', { date: '2026-05-07', weightGrams: '5', purchasePrice: '34180', walletId: A.bank }));
  await ok(as(a).post('/api/gold', { date: '2026-05-08', weightGrams: '2', purchasePrice: '13000', walletId: A.bank }));
  await ok(as(a).put('/api/gold/weight-prices', { karat: 24, weightGrams: '5', salePrice: '36685' }));
  // And silver: 100 g of 925 at its 925 price (55 × 100 = 5,500) and 1 g of 999 with no price (at its cost, 60).
  await ok(as(a).post('/api/gold', { date: '2026-05-09', metal: 'silver', karat: 925, weightGrams: '100', purchasePrice: '5000', walletId: A.bank }));
  await ok(as(a).post('/api/gold', { date: '2026-05-09', metal: 'silver', karat: 999, weightGrams: '1', purchasePrice: '60', walletId: A.bank }));
  await ok(as(a).put('/api/gold/prices', { date: '2026-05-10', metal: 'silver', karat: 925, buyPricePerGram: '60', sellPricePerGram: '55' }));
  await ok(as(a).post('/api/certificates', { certificateNumber: '1', principal: '5000', annualRatePercent: '17.25', maturityDate: '2028-11-12', durationYears: 3, walletId: A.bank }));
  // Some page views (tracked once per user / feature / day).
  await as(a).get(`/api/dashboard/overview?${monthQuery}`);
  await as(a).get(`/api/dashboard/overview?${monthQuery}`);
  await as(b).get(`/api/reports/monthly?${monthQuery}`);
});
afterAll(() => ctx.close());

describe('access control', () => {
  const adminUrls = [
    '/api/admin/overview',
    '/api/admin/users',
    `/api/admin/users/1`,
    '/api/admin/analytics/user-growth?range=30d',
    '/api/admin/analytics/monthly-activity',
    '/api/admin/analytics/wealth-history?range=30d',
    '/api/admin/analytics/features',
    '/api/admin/activity',
  ];

  it('an administrator can use every admin endpoint', async () => {
    for (const url of adminUrls) expect((await as(adminUser).get(url)).status, url).toBe(200);
  });

  it('a normal user gets 403 on every admin endpoint; signed out gets 401', async () => {
    for (const url of adminUrls) {
      const res = await as(a).get(url);
      expect(res.status, url).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect((await as(null).get(url)).status, url).toBe(401);
    }
  });

  it('new accounts are always "user", and no request can grant a role', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'sneaky@example.com', phone: testPhone(), password: 'abc12345', confirmPassword: 'abc12345', role: 'admin' },
    });
    expect(res.json().data.user.role).toBe('user');
    await as(a).patch('/api/account', { phone: testPhone(), role: 'admin', currentPassword: PASSWORD_FOR_PHONE });
    const me = await ok<any>(as(a).get('/api/account'));
    expect(me.role).toBe('user');
    expect((await as(a).get('/api/admin/overview')).status).toBe(403);
    await ctx.rawDb.query(`SELECT delete_user_account(id) FROM users WHERE email = 'sneaky@example.com'`);
  });

  it('the role is read from the database on every request (demotion takes effect immediately)', async () => {
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [b.id]);
    expect((await as(b).get('/api/admin/overview')).status).toBe(200);
    await ctx.rawDb.query(`UPDATE users SET role = 'user' WHERE id = $1`, [b.id]);
    expect((await as(b).get('/api/admin/overview')).status).toBe(403);
  });

  it('the session reports the role so the UI can show the admin area', async () => {
    expect((await ok<any>(as(adminUser).get('/api/auth/session'))).user.role).toBe('admin');
    expect((await ok<any>(as(a).get('/api/auth/session'))).user.role).toBe('user');
  });
});

describe('platform aggregates match the users\' own figures', () => {
  it('counts accounts, new and active users', async () => {
    const o = await ok<any>(as(adminUser).get('/api/admin/overview'));
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
    expect(o.users.total).toBe(rows[0]!.n);
    expect(o.users).toEqual({ total: 3, active: 3, activeWindowDays: 30, admins: 1, suspended: 0 }); // all signed in just now
    // New accounts are read from the growth chart (any period): all three registered today.
    const week = await ok<any>(as(adminUser).get('/api/admin/analytics/user-growth?range=7d'));
    expect(week.points.at(-1).registrations).toBe(3);
  });

  it('transaction totals', async () => {
    const t = (await ok<any>(as(adminUser).get('/api/admin/overview'))).transactions;
    expect(t).toEqual({
      count: 6,
      incomeCount: 2,
      incomeTotal: '14000.00',
      expenseCount: 2,
      expenseTotal: '501.00',
      transferCount: 2,
      transferTotal: '2000.00',
    });
  });

  it('wealth = Σ each user\'s wallet balances + gold value + silver value + held certificates', async () => {
    const w = (await ok<any>(as(adminUser).get('/api/admin/overview'))).wealth;
    let walletCents = 0;
    let goldCents = 0;
    let silverCents = 0;
    let certCents = 0;
    for (const u of [adminUser, a, b]) {
      const list = await ok<any>(as(u).get('/api/wallets'));
      for (const wallet of list.items ?? list) walletCents += cents(wallet.balance.balance);
      goldCents += cents((await ok<any>(as(u).get('/api/gold'))).summary.estimatedCurrentValue);
      silverCents += cents((await ok<any>(as(u).get('/api/gold?metal=silver'))).summary.estimatedCurrentValue);
      certCents += cents((await ok<any>(as(u).get('/api/certificates'))).summary.heldPrincipal);
    }
    expect(sum(w.cash, w.bank, w.wallets)).toBe(walletCents);
    expect(cents(w.gold)).toBe(goldCents);
    expect(w.gold).toBe('49685.00'); // 36,685 priced + the 2 g purchase (no price for its weight) at its cost, 13,000
    expect(w.goldUnvaluedCount).toBe(1);
    expect(w.goldGrams).toBe('7.000');
    expect(cents(w.silver)).toBe(silverCents);
    expect(w.silver).toBe('5560.00'); // 5,500 priced + the 999 gram with no price at its cost, 60 — never in gold's figures
    expect(w.silverGrams).toBe('101.000');
    expect(w.silverUnvaluedCount).toBe(1);
    expect(cents(w.certificates)).toBe(certCents);
    expect(w.certificates).toBe('5000.00');
    expect(cents(w.investments)).toBe(goldCents + silverCents + certCents);
    expect(cents(w.total)).toBe(walletCents + goldCents + silverCents + certCents);
    expect(w.cash).toBe('2000.00'); // each user moved 1000 into cash
  });

  it('records today\'s wealth snapshot (history starts now; nothing is back-filled)', async () => {
    const o = await ok<any>(as(adminUser).get('/api/admin/overview'));
    const h = await ok<any>(as(adminUser).get('/api/admin/analytics/wealth-history?range=30d'));
    expect(h.points).toHaveLength(1);
    expect(h.points[0].total).toBe(o.wealth.total);
    expect(h.trackingSince).toBe(h.points[0].day);
  });

  it('user growth buckets add up to the accounts created', async () => {
    for (const range of ['7d', '30d', '90d', '1y']) {
      const g = await ok<any>(as(adminUser).get(`/api/admin/analytics/user-growth?range=${range}`));
      expect(g.points.reduce((s: number, p: { registrations: number }) => s + p.registrations, 0), range).toBe(3);
      expect(g.points.at(-1).totalAccounts).toBe(3);
    }
    expect((await ok<any>(as(adminUser).get('/api/admin/analytics/user-growth?range=7d'))).points).toHaveLength(7);
    expect((await as(adminUser).get('/api/admin/analytics/user-growth?range=2y')).status).toBe(400);
  });

  it('monthly activity counts records by month', async () => {
    const months = await ok<any[]>(as(adminUser).get('/api/admin/analytics/monthly-activity'));
    expect(months).toHaveLength(12);
    const scenario = months.find((m) => m.month === M.start);
    expect(scenario).toEqual({ month: M.start, income: 2, expenses: 2, transfers: 2 });
  });

  it('feature usage comes from real records and tracked actions', async () => {
    const features = await ok<any[]>(as(adminUser).get('/api/admin/analytics/features'));
    const f = Object.fromEntries(features.map((x) => [x.feature, x]));
    expect(f.gold).toMatchObject({ users: 1, records: 4, usersPercent: '33.33', source: 'records' }); // gold and silver pieces
    expect(f.income).toMatchObject({ users: 2, records: 2, usersPercent: '66.67' });
    expect(f.certificates).toMatchObject({ users: 1, records: 1 });
    expect(f.dashboard.users).toBe(1); // A opened it twice today: one user, one daily view
    expect(f.dashboard.records).toBe(1);
    expect(f.reports.users).toBe(1);
  });
});

describe('privacy', () => {
  it('activity shows what happened, never amounts or other values', async () => {
    const items = await ok<any[]>(as(adminUser).get('/api/admin/activity?limit=100'));
    const kinds = new Set(items.map((i) => `${i.kind}:${i.feature ?? ''}`));
    expect(kinds).toContain('account_created:');
    expect(kinds).toContain('created:gold');
    expect(kinds).toContain('created:income');
    expect(items.every((i) => i.kind !== 'viewed')).toBe(true); // views only on request
    const text = JSON.stringify(items);
    for (const value of ['34180', '10000', '36685', '250.5']) expect(text).not.toContain(value);
    const { rows } = await ctx.rawDb.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'activity_events'`);
    expect(rows.map((r) => r.column_name).sort()).toEqual(['created_at', 'day', 'feature', 'id', 'kind', 'user_id']);
  });

  it('no credentials or tokens ever leave the admin API', async () => {
    const bodies = [
      await as(adminUser).get('/api/admin/users?pageSize=100'),
      await as(adminUser).get(`/api/admin/users/${a.id}`),
      await as(adminUser).get('/api/admin/overview'),
    ].map((r) => JSON.stringify(r.body));
    for (const body of bodies) {
      expect(body).not.toMatch(/scrypt\$|password_hash|passwordHash|token/i);
    }
  });
});

describe('user management', () => {
  it('lists, searches, filters and pages accounts', async () => {
    const all = await ok<any>(as(adminUser).get('/api/admin/users'));
    expect(all.total).toBe(3);
    expect(all.items[0]).toMatchObject({ email: expect.any(String), role: expect.any(String), status: 'active', plan: 'free' });
    const search = await ok<any>(as(adminUser).get('/api/admin/users?search=b%40example'));
    expect(search.items.map((u: { email: string }) => u.email)).toEqual(['b@example.com']);
    expect(search.items[0].transactions).toBe(3);
    expect((await ok<any>(as(adminUser).get('/api/admin/users?role=admin'))).total).toBe(1);
    const paged = await ok<any>(as(adminUser).get('/api/admin/users?pageSize=5&page=1&sort=oldest'));
    expect(paged.items[0].id).toBe(adminUser.id);
    // LIKE wildcards in the search are literal.
    expect((await ok<any>(as(adminUser).get('/api/admin/users?search=%25'))).total).toBe(0);
  });

  it('user details aggregate that account only', async () => {
    const d = await ok<any>(as(adminUser).get(`/api/admin/users/${a.id}`));
    expect(d.user).toMatchObject({ id: a.id, email: 'a@example.com', role: 'user', activeSessions: 1 });
    // Counts of that account's records only — never its amounts or balances.
    expect(d.finances).toMatchObject({ transactions: 3, incomeCount: 1, goldPurchases: 4, certificates: 1 }); // 2 gold + 2 silver pieces
    expect(JSON.stringify(d)).not.toMatch(/10000\.00|250\.50|36685|wealth|Total/);
    const bDetail = await ok<any>(as(adminUser).get(`/api/admin/users/${b.id}`));
    expect(bDetail.finances).toMatchObject({ goldPurchases: 0, incomeCount: 1 });
    expect((await as(adminUser).get('/api/admin/users/99999')).status).toBe(404);
  });

  it('a suspended account cannot sign in or keep using its session', async () => {
    const c = await ctx.registerUser('c@example.com', testPhone());
    await ctx.rawDb.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [c.id]);
    expect((await as(c).get('/api/wallets')).status).toBe(401);
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'c@example.com', password: 'test-password-1' } });
    expect(login.statusCode).toBe(403);
    await ctx.rawDb.query('SELECT delete_user_account($1)', [c.id]);
  });
});

describe('user isolation is unchanged', () => {
  it('A and B still cannot see each other\'s records', async () => {
    const aGold = await ok<any>(as(a).get('/api/gold'));
    const bGold = await ok<any>(as(b).get('/api/gold'));
    expect(aGold.transactions).toHaveLength(2);
    expect(bGold.transactions).toHaveLength(0);
    expect((await as(b).patch(`/api/gold/${aGold.transactions[0].id}`, { purchasePrice: '1' })).status).toBe(404);
    const aIncome = await ok<any>(as(a).get(`/api/income?${monthQuery}`));
    expect((await as(b).get(`/api/income/${aIncome.items[0].id}`)).status).toBe(404);
  });

  it('an admin\'s own financial screens still show only the admin\'s own data', async () => {
    const gold = await ok<any>(as(adminUser).get('/api/gold'));
    expect(gold.transactions).toHaveLength(0);
  });
});

describe('daily snapshot endpoint (Vercel Cron)', () => {
  it('requires the cron secret', async () => {
    expect((await ctx.request('GET', '/api/internal/wealth-snapshot')).status).toBe(404);
    const wrong = await ctx.app.inject({ method: 'GET', url: '/api/internal/wealth-snapshot', headers: { authorization: 'Bearer nope' } });
    expect(wrong.statusCode).toBe(404);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/internal/wealth-snapshot', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(res.statusCode).toBe(200);
  });
});
