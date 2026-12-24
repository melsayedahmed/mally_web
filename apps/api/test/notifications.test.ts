import { todayIn } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databaseForUser } from '../src/db/tenant';
import { describeDevice } from '../src/lib/device';
import { notify } from '../src/services/notifications.service';
import { generateReminders } from '../src/services/reminders.service';
import { TEST_CRON_SECRET, TEST_PASSWORD, type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
  del: (url: string) => ctx.request('DELETE', url, undefined, u.cookie),
});
const list = async (u: TestUser, qs = '') => (await as(u).get(`/api/notifications${qs}`)).body.data;
const login = (email: string, ua: string, headers: Record<string, string> = {}) =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: TEST_PASSWORD }, headers: { 'user-agent': ua, ...headers } });

async function certificate(u: TestUser, maturityDate: string, number = 'N-1') {
  const res = await as(u).post('/api/certificates', { certificateNumber: number, principal: '10000', annualRatePercent: '20', maturityDate, durationYears: 1 });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.data.id as number;
}

describe('notification basics', () => {
  it('a new account gets a welcome notification; list, summary and unread count', async () => {
    const page = await list(ctx.user);
    expect(page.items.map((n: { type: string }) => n.type)).toEqual(['welcome']);
    expect(page.unreadCount).toBe(1);
    const summary = (await ctx.get('/api/notifications/summary')).body.data;
    expect(summary.unreadCount).toBe(1);
    expect(summary.latest[0]).toMatchObject({ category: 'system', title: 'أهلاً بك في مالي', readAt: null, actionUrl: '/onboarding' });
  });

  it('mark one read, mark all read, delete', async () => {
    for (let i = 0; i < 3; i++) await notify(ctx.rawDb, ctx.user.id, { category: 'financial', type: 'expense_reminder', title: `t${i}`, message: 'm' });
    const page = await list(ctx.user);
    expect(page.unreadCount).toBe(4);
    const read = await ctx.post(`/api/notifications/${page.items[0].id}/read`, {});
    expect(read.body.data.readAt).toBeTruthy();
    expect((await list(ctx.user)).unreadCount).toBe(3);
    expect((await ctx.post('/api/notifications/read-all', {})).body.data.updated).toBe(3);
    expect((await list(ctx.user)).unreadCount).toBe(0);
    expect((await ctx.del(`/api/notifications/${page.items[1].id}`)).status).toBe(204);
    expect((await list(ctx.user)).items).toHaveLength(3);
    expect((await ctx.post('/api/notifications/999999/read', {})).status).toBe(404);
  });

  it('filters by status, category and text, and pages with a cursor', async () => {
    for (let i = 0; i < 25; i++) await notify(ctx.rawDb, ctx.user.id, { category: 'financial', type: 'expense_reminder', title: `تذكير ${i}`, message: 'سجّل مصروفاتك' });
    await notify(ctx.rawDb, ctx.user.id, { category: 'certificates', type: 'certificate_maturity', title: 'شهادة', message: 'تستحق قريباً' });
    const first = await list(ctx.user, '?limit=10');
    expect(first.items).toHaveLength(10);
    expect(first.nextCursor).toBe(first.items[9].id);
    const second = await list(ctx.user, `?limit=10&before=${first.nextCursor}`);
    expect(second.items[0].id).toBeLessThan(first.items[9].id);
    expect((await list(ctx.user, '?category=certificates')).items).toHaveLength(1);
    expect((await list(ctx.user, `?search=${encodeURIComponent('تذكير 7')}`)).items).toHaveLength(1);
    await ctx.post('/api/notifications/read-all', {});
    await notify(ctx.rawDb, ctx.user.id, { category: 'financial', type: 'x', title: 'new', message: 'm' });
    expect((await list(ctx.user, '?status=unread')).items.map((n: { title: string }) => n.title)).toEqual(['new']);
    expect((await list(ctx.user, '?status=read&limit=50')).items).toHaveLength(27);
  });
});

describe('security notifications', () => {
  it('new sign-in: device + approximate location, once per device per day; never the IP', async () => {
    await login(ctx.user.email, CHROME_WINDOWS, { 'x-vercel-ip-city': 'Cairo', 'x-vercel-ip-country': 'EG' });
    await login(ctx.user.email, CHROME_WINDOWS, { 'x-vercel-ip-city': 'Cairo', 'x-vercel-ip-country': 'EG' });
    await login(ctx.user.email, SAFARI_IPHONE);
    const logins = (await list(ctx.user, '?category=security')).items.filter((n: { type: string }) => n.type === 'new_login');
    expect(logins).toHaveLength(2);
    const chrome = logins.find((n: { metadata: { device: string } }) => n.metadata.device === 'Chrome على Windows');
    expect(chrome.metadata).toEqual({ device: 'Chrome على Windows', location: 'Cairo، EG' });
    expect(chrome.message).toContain('Chrome على Windows');
    expect(JSON.stringify(logins)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(describeDevice(SAFARI_IPHONE)).toBe('Safari على iOS');
  });

  it('password change and phone change always notify, even with every optional category off', async () => {
    await ctx.put('/api/notifications/preferences', {
      inAppCertificates: false, inAppFinancial: false, inAppGeneral: false,
      emailSecurity: false, emailCertificates: false, emailSummaries: false, pushEnabled: false,
    });
    await ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: 'new-pass-77', confirmPassword: 'new-pass-77' });
    await ctx.patch('/api/account', { phone: testPhone(), currentPassword: 'new-pass-77' });
    const types = (await list(ctx.user, '?category=security')).items.map((n: { type: string }) => n.type);
    expect(types).toEqual(expect.arrayContaining(['password_changed', 'phone_changed']));
  });

  it('password reset notifies', async () => {
    await ctx.request('POST', '/api/auth/forgot-password', { email: ctx.user.email });
    const token = /#token=(.+)$/.exec(ctx.mail[0]!.link)![1]!;
    await ctx.request('POST', '/api/auth/reset-password', { token, password: 'reset-pass-1', confirmPassword: 'reset-pass-1' });
    const fresh = String((await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ctx.user.email, password: 'reset-pass-1' } })).headers['set-cookie']).split(';')[0]!;
    const types = (await ctx.request('GET', '/api/notifications?category=security', undefined, fresh)).body.data.items.map((n: { type: string }) => n.type);
    expect(types).toContain('password_reset');
  });
});

describe('preferences', () => {
  it('defaults, save, and they control what is created', async () => {
    const defaults = (await ctx.get('/api/notifications/preferences')).body.data;
    expect(defaults).toMatchObject({ inAppCertificates: true, inAppFinancial: true, inAppGeneral: true, emailSecurity: true, pushEnabled: false });
    expect(defaults.channels).toEqual({ inApp: true, email: false, push: false }); // honest: no email/push delivery configured
    const saved = (await ctx.put('/api/notifications/preferences', { ...defaults, inAppCertificates: false, channels: undefined })).body.data;
    expect(saved.inAppCertificates).toBe(false);
    expect(await notify(ctx.rawDb, ctx.user.id, { category: 'certificates', type: 'certificate_maturity', title: 't', message: 'm' })).toBe(false);
    expect(await notify(ctx.rawDb, ctx.user.id, { category: 'financial', type: 'expense_reminder', title: 't', message: 'm' })).toBe(true);
    expect(await notify(ctx.rawDb, ctx.user.id, { category: 'security', type: 'new_login', title: 't', message: 'm' })).toBe(true);
    expect((await ctx.put('/api/notifications/preferences', { inAppCertificates: 'yes' })).status).toBe(400);
  });

  it('the daily expense reminder has its own switch; an app version that doesn’t send it leaves it as it was', async () => {
    const { inAppExpenseReminder, ...older } = (await ctx.get('/api/notifications/preferences')).body.data;
    expect(inAppExpenseReminder).toBe(true);
    expect((await ctx.put('/api/notifications/preferences', { ...older, inAppExpenseReminder: false })).body.data.inAppExpenseReminder).toBe(false);
    const saved = (await ctx.put('/api/notifications/preferences', { ...older, inAppBudget: false })).body.data;
    expect(saved).toMatchObject({ inAppBudget: false, inAppExpenseReminder: false });
    // A first save without it starts on.
    const b = await ctx.registerUser('older-app@example.com', testPhone());
    expect((await as(b).put('/api/notifications/preferences', older)).body.data.inAppExpenseReminder).toBe(true);
  });
});

describe('automatic certificate reminders', () => {
  it('maturity: 30 days, 7 days, tomorrow, matured — each once, from the real maturity date', async () => {
    const id = await certificate(ctx.user, '2027-06-30');
    const stages = async () =>
      (await list(ctx.user, '?category=certificates&limit=50')).items.filter((n: { metadata: { certificateId: number; returnId?: number } }) => n.metadata.certificateId === id && !n.metadata.returnId);

    expect((await generateReminders(ctx.rawDb, '2027-05-30')).created).toBe(0); // 31 days: too early
    await generateReminders(ctx.rawDb, '2027-05-31'); // 30 days
    await generateReminders(ctx.rawDb, '2027-05-31'); // job re-run: no duplicate
    await generateReminders(ctx.rawDb, '2027-06-05'); // 25 days: still the 30-day stage
    expect((await stages()).map((n: { title: string }) => n.title)).toEqual(['شهادة تقترب من الاستحقاق']);
    expect((await stages())[0].message).toContain('30 يوماً');
    await generateReminders(ctx.rawDb, '2027-06-23'); // 7 days
    await generateReminders(ctx.rawDb, '2027-06-29'); // tomorrow
    await generateReminders(ctx.rawDb, '2027-06-30'); // matured
    await generateReminders(ctx.rawDb, '2027-07-01');
    const titles = (await stages()).map((n: { title: string }) => n.title);
    expect(titles).toEqual(['شهادة استحقت', 'شهادة تستحق غداً', 'شهادة تستحق قريباً', 'شهادة تقترب من الاستحقاق']);
    expect((await stages())[0].actionUrl).toBe(`/certificates?certificate=${id}`);
    // Long after maturity a late job does not back-fill.
    const later = await ctx.registerUser('late@example.com', testPhone());
    await certificate(later, '2027-06-30');
    await generateReminders(ctx.rawDb, '2027-08-30');
    expect((await list(later, '?category=certificates')).items).toHaveLength(0);
  });

  it('quarterly returns: 7 days, tomorrow, today, passed — from the actual schedule', async () => {
    const id = await certificate(ctx.user, '2027-06-30');
    const detail = (await ctx.get(`/api/certificates/${id}`)).body.data;
    const first = detail.returns.find((r: { status: string; dueDate: string }) => r.status === 'expected' && r.dueDate >= '2026-10-06');
    const due = first.dueDate as string;
    const shift = (n: number) => {
      const d = new Date(`${due}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    for (const day of [shift(-8), shift(-7), shift(-7), shift(-3), shift(-1), shift(0), shift(2), shift(2), shift(9)]) await generateReminders(ctx.rawDb, day);
    const forReturn = (await list(ctx.user, '?category=certificates&limit=50')).items.filter((n: { metadata: { returnId?: number } }) => n.metadata.returnId === first.id);
    expect(forReturn.map((n: { title: string }) => n.title)).toEqual(['مر موعد العائد الربع سنوي', 'العائد الربع سنوي مستحق اليوم', 'العائد الربع سنوي غداً', 'العائد الربع سنوي قريب']);
    expect(forReturn.every((n: { metadata: { dueDate: string } }) => n.metadata.dueDate === due)).toBe(true);
  });

  it('uses the Cairo calendar date: 22:30 UTC on May 30 is already May 31 in Cairo', async () => {
    await certificate(ctx.user, '2027-06-30');
    const cairoToday = todayIn('Africa/Cairo', new Date('2027-05-30T22:30:00Z'));
    expect(cairoToday).toBe('2027-05-31'); // UTC would say May 30 (31 days → no reminder)
    expect((await generateReminders(ctx.rawDb, cairoToday)).created).toBeGreaterThan(0);
  });

  it('redeemed certificates and received returns are not reminded', async () => {
    const id = await certificate(ctx.user, '2027-06-30');
    await ctx.rawDb.query(`UPDATE bank_certificates SET redeemed_date = '2027-06-01' WHERE id = $1`, [id]);
    await generateReminders(ctx.rawDb, '2027-06-29');
    expect((await list(ctx.user, '?category=certificates')).items).toHaveLength(0);
  });

  it('the daily job runs reminders for every user and needs the cron secret', async () => {
    expect((await ctx.request('GET', '/api/internal/daily-jobs')).status).toBe(404);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.snapshot).toBe(true);
  });
});

describe('financial reminders', () => {
  it('monthly summary in the first week; the expense reminder is the evening job’s, never the daily one’s', async () => {
    const wallets = (await ctx.get('/api/wallets')).body.data;
    const cash = (wallets.items ?? wallets)[0].id;
    const cats = (await ctx.get('/api/categories')).body.data;
    const cat = (cats.items ?? cats)[0].id;
    await ctx.patch(`/api/wallets/${cash}`, { openingDate: '2026-01-01' });
    await ctx.post('/api/expenses', { date: '2026-09-25', amount: '120', walletId: cash, categoryId: cat });
    await ctx.post('/api/income', { date: '2026-09-02', amount: '5000', walletId: cash, incomeSourceId: (await ctx.db.query<{ id: number }>('SELECT id FROM income_sources ORDER BY id LIMIT 1')).rows[0]!.id });
    await generateReminders(ctx.rawDb, '2026-09-28');
    await generateReminders(ctx.rawDb, '2026-10-03'); // month summary for September
    await generateReminders(ctx.rawDb, '2026-10-04');
    const items = (await list(ctx.user, '?category=financial')).items;
    expect(items.filter((n: { type: string }) => n.type === 'expense_reminder')).toHaveLength(0);
    const summary = items.filter((n: { type: string }) => n.type === 'monthly_summary');
    expect(summary).toHaveLength(1);
    // Formatted in the account's currency (EGP here), with the amounts kept in the metadata.
    expect(summary[0].message).toContain('5,000.00 ج.م');
    expect(summary[0].message).toContain('120.00 ج.م');
    expect(summary[0].metadata).toMatchObject({ income: '5000.00', expenses: '120.00', currency: 'EGP' });
  });
});

describe('isolation between users', () => {
  it('B cannot read, mark, delete or list A\'s notifications, nor change A\'s preferences', async () => {
    const b = await ctx.registerUser('b@example.com', testPhone());
    const aNote = (await list(ctx.user)).items[0];
    expect((await as(b).post(`/api/notifications/${aNote.id}/read`)).status).toBe(404);
    expect((await as(b).del(`/api/notifications/${aNote.id}`)).status).toBe(404);
    await as(b).post('/api/notifications/read-all');
    expect((await list(ctx.user)).items[0]).toMatchObject({ id: aNote.id, readAt: null });
    expect((await list(b)).items.map((n: { id: number }) => n.id)).not.toContain(aNote.id);

    await as(b).put('/api/notifications/preferences', {
      inAppCertificates: false, inAppFinancial: false, inAppGeneral: false,
      emailSecurity: false, emailCertificates: false, emailSummaries: false, pushEnabled: false,
    });
    expect((await ctx.get('/api/notifications/preferences')).body.data.inAppCertificates).toBe(true);
  });

  it('at the database: B\'s role sees only B\'s rows and can only change read_at', async () => {
    const b = await ctx.registerUser('b@example.com', testPhone());
    const dbB = databaseForUser(ctx.rawDb, b.id);
    const { rows } = await dbB.query<{ user_id: number }>('SELECT DISTINCT user_id FROM notifications');
    expect(rows).toEqual([{ user_id: b.id }]);
    expect((await dbB.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 RETURNING id', [ctx.user.id])).rows).toEqual([]);
    await expect(dbB.query(`UPDATE notifications SET title = 'x'`)).rejects.toMatchObject({ code: '42501' });
    await expect(
      dbB.query(`INSERT INTO notifications (category, type, title, message) VALUES ('security', 'fake', 't', 'm')`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(dbB.query(`UPDATE notification_preferences SET in_app_general = false WHERE user_id = $1 RETURNING user_id`, [ctx.user.id])).resolves.toMatchObject({ rows: [] });
  });
});

describe('admin announcements', () => {
  it('admins send to everyone (deduped); normal users cannot', async () => {
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const b = await ctx.registerUser('b@example.com', testPhone());
    const c = await ctx.registerUser('c@example.com', testPhone());
    await as(c).put('/api/notifications/preferences', {
      inAppCertificates: true, inAppFinancial: true, inAppGeneral: false,
      emailSecurity: true, emailCertificates: false, emailSummaries: false, pushEnabled: false,
    });
    expect((await as(b).post('/api/admin/announcements', { kind: 'announcement', title: 'x', message: 'y' })).status).toBe(403);

    const update = await ctx.post('/api/admin/announcements', { kind: 'product_update', title: 'ميزة جديدة', message: 'أضفنا الإشعارات', actionUrl: '/notifications' });
    expect(update.status).toBe(201);
    expect(update.body.data.delivered).toBe(2); // C turned general notices off
    const maintenance = await ctx.post('/api/admin/announcements', { kind: 'maintenance', title: 'صيانة', message: 'صيانة الليلة' });
    expect(maintenance.body.data.delivered).toBe(3); // maintenance reaches everyone
    const bSystem = (await list(b, '?category=system')).items.map((n: { type: string }) => n.type);
    expect(bSystem).toEqual(expect.arrayContaining(['product_update', 'maintenance']));
    expect((await ctx.post('/api/admin/announcements', { kind: 'announcement', title: 'x', message: 'y', actionUrl: 'https://evil.example' })).status).toBe(400);
  });
});

describe('reminder wording', () => {
  it('names the certificate without a bank when none was entered', async () => {
    await certificate(ctx.user, '2027-06-30', 'B-77');
    await generateReminders(ctx.rawDb, '2027-06-23');
    const items = (await list(ctx.user, '?category=certificates')).items;
    const maturity = items.find((x: { type: string }) => x.type === 'certificate_maturity');
    expect(maturity.message).toContain('الشهادة رقم B-77 تستحق');
    expect(JSON.stringify(items.map((x: { message: string }) => x.message))).not.toContain('null');
  });
});
