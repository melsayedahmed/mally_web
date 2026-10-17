/**
 * Admin operations: suspending / reactivating accounts (server-side role
 * check, no self or admin targets, sessions end, logged) and the system
 * status page (scheduled-job runs recorded, counts only, no secrets).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CRON_SECRET, TEST_PASSWORD, type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let adminUser: TestUser;
let other: TestUser;

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown) => ctx.request('POST', url, body, u.cookie),
});

beforeAll(async () => {
  ctx = await createTestContext();
  adminUser = ctx.user;
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [adminUser.id]);
  other = await ctx.registerUser('member@example.com', testPhone());
});
afterAll(() => ctx.close());

describe('account status', () => {
  it('is refused to a non-admin, for oneself and for another administrator', async () => {
    expect((await as(other).post(`/api/admin/users/${adminUser.id}/status`, { status: 'suspended' })).status).toBe(403);
    expect((await as(adminUser).post(`/api/admin/users/${adminUser.id}/status`, { status: 'suspended' })).status).toBe(422);
    const second = await ctx.registerUser('second.admin@example.com', testPhone());
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [second.id]);
    expect((await as(adminUser).post(`/api/admin/users/${second.id}/status`, { status: 'suspended' })).status).toBe(422);
    expect((await as(adminUser).post(`/api/admin/users/999999/status`, { status: 'suspended' })).status).toBe(404);
    expect((await as(adminUser).post(`/api/admin/users/${other.id}/status`, { status: 'frozen' })).status).toBe(400);
  });

  it('suspending ends every session and blocks sign-in; reactivating restores sign-in', async () => {
    expect((await as(other).get('/api/wallets')).status).toBe(200);
    const res = await as(adminUser).post(`/api/admin/users/${other.id}/status`, { status: 'suspended' });
    expect(res.status).toBe(200);
    expect(res.body.data.user.status).toBe('suspended');
    expect(res.body.data.user.activeSessions).toBe(0);
    expect((await as(other).get('/api/wallets')).status).toBe(401);
    const login = () => ctx.request('POST', '/api/auth/login', { email: other.email, password: TEST_PASSWORD });
    expect((await login()).status).toBe(403);

    const back = await as(adminUser).post(`/api/admin/users/${other.id}/status`, { status: 'active' });
    expect(back.body.data.user.status).toBe('active');
    const again = await login();
    expect(again.status).toBe(200);
    other = { ...other, cookie: String(again.headers['set-cookie']).split(';')[0]! };
    expect((await as(other).get('/api/wallets')).status).toBe(200);

    const { rows } = await ctx.rawDb.query<{ kind: string; user_id: number; detail: { targetUserId: number } }>(
      `SELECT kind, user_id, detail FROM security_events WHERE kind IN ('admin_user_suspended', 'admin_user_reactivated') ORDER BY id`,
    );
    expect(rows.map((r) => r.kind)).toEqual(['admin_user_suspended', 'admin_user_reactivated']);
    expect(rows.every((r) => r.user_id === adminUser.id && r.detail.targetUserId === other.id)).toBe(true);
  });

  it('the user detail counts records only, never amounts', async () => {
    const d = (await as(adminUser).get(`/api/admin/users/${other.id}`)).body.data;
    expect(d.finances).toMatchObject({ creditCards: 0, installmentPlans: 0, investmentPortfolios: 0, clouds: 0, recurring: 0 });
    for (const v of Object.values(d.finances)) expect(typeof v).toBe('number');
  });
});

describe('system status', () => {
  it('records each daily-job run with its steps and reports it to administrators only', async () => {
    expect((await as(other).get('/api/admin/system')).status).toBe(403);
    const before = (await as(adminUser).get('/api/admin/system')).body.data;
    expect(before.daily.lastRun).toBeNull();
    expect(before.migrations.pending).toEqual([]);
    expect(before.migrations.applied).toBe(before.migrations.known);

    const job = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(job.statusCode).toBe(200);
    const s = (await as(adminUser).get('/api/admin/system')).body.data;
    expect(s.daily.scheduled).toBe(true);
    expect(s.daily.lastRun.status).toBe('ok');
    expect(s.daily.lastRun.finishedAt).not.toBeNull();
    expect(s.daily.lastRun.steps).toMatchObject({ snapshot: 'ok', reminders: 'ok', recurring: 'ok', market: 'skipped', email: 'ok' });
    expect(s.daily.lastSuccessAt).toBe(s.daily.lastRun.finishedAt);
    expect(s.daily.lastRun.stalled).toBe(false);
    // Before the first run the job was overdue; after a complete run nothing needs attention.
    expect(before.warnings.map((w: { code: string }) => w.code)).toEqual(['daily_overdue']);
    expect(s.warnings).toEqual([]);
    expect(s.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(s.security24h.some((e: { kind: string }) => e.kind === 'admin_user_suspended')).toBe(true);
    // Configuration is reported as flags; no secret value appears anywhere in the response.
    const raw = JSON.stringify(s);
    expect(raw).not.toContain(TEST_CRON_SECRET);
    expect(typeof s.email.configured).toBe('boolean');
  });
});

describe('announcements', () => {
  it('sends to active accounts and lists past announcements with delivery counts (admins only)', async () => {
    expect((await as(other).get('/api/admin/announcements')).status).toBe(403);
    expect((await as(adminUser).post('/api/admin/announcements', { kind: 'announcement', title: '', message: 'x' })).status).toBe(400);
    const sent = await as(adminUser).post('/api/admin/announcements', { kind: 'maintenance', title: 'صيانة', message: 'صيانة مجدولة الليلة', actionUrl: '/help' });
    expect(sent.status).toBe(201);
    const list = (await as(adminUser).get('/api/admin/announcements')).body.data;
    expect(list[0]).toMatchObject({ kind: 'maintenance', title: 'صيانة', actionUrl: '/help', delivered: sent.body.data.delivered, read: 0, createdBy: adminUser.email });
    expect(list[0].delivered).toBeGreaterThan(0);
  });
});
