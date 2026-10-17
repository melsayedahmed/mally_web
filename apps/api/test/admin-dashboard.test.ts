/**
 * The admin overview after the dashboard audit: an empty platform, one rule
 * for "active account" (overview count = users-list filter), the warnings
 * (one list for the overview and the system page, from recorded facts),
 * recent administrator actions, rejected filters, and the startup guard that
 * keeps every /api/admin route behind the admin role.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { TEST_CRON_SECRET, type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

async function setup(options: Parameters<typeof createTestContext>[0] = {}) {
  ctx = await createTestContext(options);
  open = ctx;
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
  return ctx.user;
}
const get = async (url: string, u: TestUser = ctx.user) => {
  const res = await ctx.request('GET', url, undefined, u.cookie);
  if (res.status !== 200) throw new Error(`${url} → ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const runDailyJob = () => ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });

describe('an empty platform (only the administrator)', () => {
  it('every admin screen loads with zero counts, money withheld and nothing invented', async () => {
    await setup(); // default privacy threshold: 5 accounts with financial data
    const o = await get('/api/admin/overview');
    expect(o.users).toEqual({ total: 1, active: 1, activeWindowDays: 30, admins: 1, suspended: 0 });
    expect(o.wealth).toBeNull();
    expect(o.financialPrivacy).toEqual({ minContributors: 5, contributors: 0, suppressed: true });
    expect(o.transactions).toEqual({ count: 0, incomeCount: 0, incomeTotal: null, expenseCount: 0, expenseTotal: null, transferCount: 0, transferTotal: null });
    expect(o.adminActions).toEqual([]);
    // Scheduled (the tests set CRON_SECRET) but never run yet.
    expect(o.warnings).toEqual([{ code: 'daily_overdue', severity: 'warning', lastRunAt: null }]);
    // Removed from the overview: placeholder billing figures and the table-wide row count.
    expect(o).not.toHaveProperty('subscriptions');
    expect(o).not.toHaveProperty('health');

    const growth = await get('/api/admin/analytics/user-growth?range=7d');
    expect(growth.points.reduce((s: number, p: { registrations: number }) => s + p.registrations, 0)).toBe(1);
    expect((await get('/api/admin/analytics/monthly-activity')).every((m: { income: number; expenses: number; transfers: number }) => m.income + m.expenses + m.transfers === 0)).toBe(true);
    const history = await get('/api/admin/analytics/wealth-history?range=30d');
    expect(history.points).toEqual([]); // days below the threshold are never shown
    expect(history.privacy.suppressed).toBe(true);
    expect((await get('/api/admin/analytics/features')).every((f: { users: number }) => f.users === 0)).toBe(true);
    expect((await get('/api/admin/users')).total).toBe(1);
    const system = await get('/api/admin/system');
    expect(system.warnings).toEqual(o.warnings);
    expect(typeof system.database.latencyMs).toBe('number');
    expect(system.market).toEqual({ failed24h: 0 });
  });
});

describe('one rule for an active account', () => {
  it('the overview count equals the users list filtered "active"; inactive = everyone else', async () => {
    await setup();
    const fresh = await ctx.registerUser('fresh@example.com', testPhone());
    const stale = await ctx.registerUser('stale@example.com', testPhone());
    const suspended = await ctx.registerUser('suspended@example.com', testPhone());
    await ctx.rawDb.query(`UPDATE users SET last_active_at = now() - interval '40 days' WHERE id = $1`, [stale.id]);
    // Suspended through the API: active a minute ago, but no longer an active account.
    expect((await ctx.request('POST', `/api/admin/users/${suspended.id}/status`, { status: 'suspended' }, ctx.user.cookie)).status).toBe(200);

    const o = await get('/api/admin/overview');
    const active = await get('/api/admin/users?activity=active&pageSize=100');
    const inactive = await get('/api/admin/users?activity=inactive&pageSize=100');
    expect(o.users).toMatchObject({ total: 4, active: 2, suspended: 1 });
    expect(active.total).toBe(o.users.active);
    expect(active.items.map((u: { id: number }) => u.id).sort()).toEqual([ctx.user.id, fresh.id].sort());
    expect(inactive.items.map((u: { id: number }) => u.id).sort()).toEqual([stale.id, suspended.id].sort());
    expect(active.total + inactive.total).toBe(o.users.total);
    expect((await get('/api/admin/users?status=suspended')).total).toBe(o.users.suspended);
  });
});

describe('recent administrator actions', () => {
  it('lists suspensions, reactivations, announcements and market changes, newest first — not account views', async () => {
    const admin = await setup();
    const member = await ctx.registerUser('member@example.com', testPhone());
    const post = (url: string, body: unknown) => ctx.request('POST', url, body, admin.cookie);
    await get(`/api/admin/users/${member.id}`); // a view: logged, but not an action
    expect((await post(`/api/admin/users/${member.id}/status`, { status: 'suspended' })).status).toBe(200);
    expect((await post(`/api/admin/users/${member.id}/status`, { status: 'active' })).status).toBe(200);
    expect((await post('/api/admin/announcements', { kind: 'announcement', title: 'تحديث', message: 'ميزة جديدة' })).status).toBe(201);
    expect((await ctx.request('PUT', '/api/admin/market/settings', { autoRefresh: false, symbolsRefreshDays: 7 }, admin.cookie)).status).toBe(200);

    const actions = (await get('/api/admin/overview')).adminActions as { kind: string; userId: number; userEmail: string; detail: Record<string, unknown> }[];
    expect(actions.map((a) => a.kind)).toEqual(['admin_market_change', 'admin_announcement', 'admin_user_reactivated', 'admin_user_suspended']);
    expect(actions.every((a) => a.userId === admin.id && a.userEmail === admin.email)).toBe(true);
    expect(actions[2]!.detail).toMatchObject({ targetUserId: member.id });
    // The full log still has the view.
    const log = await get('/api/admin/security-events?kind=admin_user_viewed');
    expect(log).toHaveLength(1);
    // Never shown to a non-administrator (the member's own session ended with the suspension, so another account asks).
    const bystander = await ctx.registerUser('bystander@example.com', testPhone());
    expect((await ctx.request('GET', '/api/admin/overview', undefined, bystander.cookie)).status).toBe(403);
  });
});

describe('a cached overview still shows an action at once', () => {
  it('money totals may come from the cache; accounts and admin actions never do', async () => {
    const admin = await setup({ adminCacheMs: 60_000 });
    const member = await ctx.registerUser('cached@example.com', testPhone());
    const before = await get('/api/admin/overview');
    expect(before.users.suspended).toBe(0);
    expect((await ctx.request('POST', `/api/admin/users/${member.id}/status`, { status: 'suspended' }, admin.cookie)).status).toBe(200);
    const after = await get('/api/admin/overview');
    expect(after.generatedAt).toBe(before.generatedAt); // the totals were served from the cache…
    expect(after.users).toMatchObject({ suspended: 1, active: 1 }); // …but not the accounts
    expect(after.adminActions.map((a: { kind: string }) => a.kind)).toEqual(['admin_user_suspended']);
  });
});

describe('warnings: one list, from recorded facts', () => {
  it('follows the daily job, a stalled or partial run, failed market syncs and a pending migration — identical on the overview and the system page', async () => {
    await setup();
    const warnings = async () => {
      const o = (await get('/api/admin/overview')).warnings;
      expect((await get('/api/admin/system')).warnings).toEqual(o);
      return o as { code: string; severity: string; [k: string]: unknown }[];
    };
    expect((await warnings()).map((w) => w.code)).toEqual(['daily_overdue']);

    expect((await runDailyJob()).statusCode).toBe(200);
    expect(await warnings()).toEqual([]);

    // A run that some steps failed: named, but the job ran today, so not overdue.
    await ctx.rawDb.query(
      `INSERT INTO job_runs (job, status, steps, started_at, finished_at) VALUES ('daily', 'partial', '{"snapshot":"ok","email":"failed"}', now() + interval '1 second', now() + interval '2 seconds')`,
    );
    expect(await warnings()).toEqual([expect.objectContaining({ code: 'daily_partial', severity: 'warning', steps: ['email'] })]);

    // A run that never recorded its end, 20 minutes on: critical, listed first.
    await ctx.rawDb.query(`UPDATE job_runs SET started_at = now() - interval '2 hours', finished_at = now() - interval '2 hours'`);
    await ctx.rawDb.query(`INSERT INTO job_runs (job, status, started_at) VALUES ('daily', 'running', now() - interval '20 minutes')`);
    expect(await warnings()).toEqual([{ code: 'daily_stalled', severity: 'critical', startedAt: expect.any(String) }]);
    const system = await get('/api/admin/system');
    expect(system.daily.lastRun).toMatchObject({ status: 'running', stalled: true });

    // Failed market-data runs in the last 24 hours.
    await ctx.rawDb.query(
      `INSERT INTO market_data_runs (provider, kind, status, detail, counts, started_at, finished_at) VALUES ('egx', 'quotes', 'failed', 'timeout', '{}', now(), now()), ('egx', 'quotes', 'failed', 'timeout', '{}', now() - interval '2 days', now() - interval '2 days')`,
    );
    expect(await warnings()).toContainEqual({ code: 'market_sync_failed', severity: 'warning', count: 1 });

    // A migration the database has not applied (disposable test database).
    const { rows } = await ctx.rawDb.query<{ id: string }>('DELETE FROM schema_migrations WHERE id = (SELECT max(id) FROM schema_migrations) RETURNING id');
    const first = (await warnings())[0];
    expect(first).toEqual({ code: 'migrations_pending', severity: 'critical', ids: [rows[0]!.id] });
  });

  it('a production server without email says so; development does not', async () => {
    await setup();
    expect((await get('/api/admin/system')).warnings.map((w: { code: string }) => w.code)).not.toContain('email_not_configured');
    const prod = await buildApp({ db: ctx.rawDb, production: true, emailConfigured: false, adminCacheMs: 0, cronSecret: TEST_CRON_SECRET });
    try {
      const res = await prod.inject({ method: 'GET', url: '/api/admin/system', headers: { cookie: ctx.user.cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.warnings.map((w: { code: string }) => w.code)).toContain('email_not_configured');
    } finally {
      await prod.close();
    }
  });
});

describe('admin inputs are validated', () => {
  it('rejects out-of-range pages and sizes, unknown filters and malformed ids with 400', async () => {
    await setup();
    for (const url of [
      '/api/admin/users?page=0',
      '/api/admin/users?pageSize=500',
      '/api/admin/users?pageSize=1',
      '/api/admin/users?sort=email',
      '/api/admin/users?status=frozen',
      '/api/admin/users?role=root',
      '/api/admin/users?activity=sometimes',
      `/api/admin/users?search=${'x'.repeat(101)}`,
      '/api/admin/users/abc',
      '/api/admin/users/-1',
      '/api/admin/activity?before=-5',
      '/api/admin/activity?limit=1000',
      '/api/admin/security-events?kind=DROP%20TABLE',
      '/api/admin/analytics/wealth-history?range=all',
    ]) {
      const res = await ctx.request('GET', url, undefined, ctx.user.cookie);
      expect(res.status, url).toBe(400);
    }
    // A page past the end is empty, not an error.
    expect(await get('/api/admin/users?page=50')).toMatchObject({ items: [], total: 1, page: 50 });
  });
});

describe('every /api/admin route requires the admin role', () => {
  it('an admin route declared without config.admin stops the server from starting', async () => {
    await setup();
    const app = await buildApp({ db: ctx.rawDb, adminCacheMs: 0 });
    let error: unknown = null;
    try {
      app.get('/api/admin/forgotten', { config: { tenant: false } }, async () => ({ data: 'secret' }));
      await app.ready();
    } catch (err) {
      error = err;
    } finally {
      await app.close().catch(() => undefined);
    }
    expect(String(error)).toMatch(/must be declared with config\.admin = true/);
  });
});
