/**
 * Email from the platform's sender account: SMTP settings (Gmail App
 * Password), the sender name, and notification emails — which notices go by
 * email, to whom, once only, within the daily cap, and never at the cost of
 * the action that produced them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import type { Mailer, NotificationMail } from '../src/lib/mailer';
import { resendMailer, smtpConfigFrom } from '../src/lib/mailer';
import { deliverEmails } from '../src/services/email-delivery.service';
import { notify } from '../src/services/notifications.service';
import { TEST_CRON_SECRET, TEST_PASSWORD, type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

const APP_PASSWORD = 'abcd efgh ijkl mnop';
const APP_URL = 'https://mally.example';

describe('sender configuration', () => {
  it('Gmail SMTP with an App Password; the sender is "Mally System <account>"', () => {
    const config = loadConfig({ SMTP_USER: 'mallyfinancemanagement@gmail.com', SMTP_PASS: APP_PASSWORD });
    expect(config.mail.smtp).toEqual({ host: 'smtp.gmail.com', port: 465, secure: true, user: 'mallyfinancemanagement@gmail.com', pass: 'abcdefghijklmnop' });
    expect(config.mail.from).toBe('Mally System <mallyfinancemanagement@gmail.com>');
    expect(config.mail.warning).toBeNull();
    expect(config.mail.dailyLimit).toBe(400);
    expect(loadConfig({ SMTP_USER: 'mallyfinancemanagement@gmail.com', SMTP_PASS: APP_PASSWORD, MAIL_FROM: 'Other <x@y.com>' }).mail.from).toBe('Other <x@y.com>');
    expect(smtpConfigFrom({ SMTP_USER: 'a@b.com', SMTP_PASS: 'secret', SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' }).smtp).toMatchObject({
      port: 587,
      secure: false,
    });
  });

  it('refuses a normal Gmail password, and invalid settings turn SMTP off without stopping the app or revealing the password', () => {
    for (const env of [
      { SMTP_USER: 'mallyfinancemanagement@gmail.com', SMTP_PASS: 'MyNormalPassword!2024' },
      { SMTP_USER: 'mallyfinancemanagement@gmail.com' },
      { SMTP_PASS: APP_PASSWORD },
      { SMTP_USER: 'not-an-email', SMTP_PASS: APP_PASSWORD },
      { SMTP_USER: 'mallyfinancemanagement@gmail.com', SMTP_PASS: APP_PASSWORD, SMTP_PORT: 'abc' },
    ]) {
      const config = loadConfig(env);
      expect(config.mail.smtp).toBeNull();
      expect(config.mail.warning).toMatch(/^Email via SMTP is off: /);
      expect(config.mail.warning).not.toContain('MyNormalPassword');
      expect(config.mail.warning).not.toContain('abcd');
    }
    expect(loadConfig({}).mail).toMatchObject({ smtp: null, warning: null });
  });

  it('notification email: escaped content, a link into the app and a way to turn it off', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: { body: string }) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await resendMailer('key', 'Mally System <mallyfinancemanagement@gmail.com>').sendNotification({
        to: 'user@example.com',
        title: 'تم تغيير كلمة المرور',
        message: 'نص <script>alert(1)</script>',
        link: `${APP_URL}/settings/account`,
        preferencesLink: `${APP_URL}/settings/notifications`,
      });
      const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
      expect(body).toMatchObject({ from: 'Mally System <mallyfinancemanagement@gmail.com>', to: ['user@example.com'], subject: 'تم تغيير كلمة المرور — مالي' });
      expect(body.html).not.toContain('<script>');
      expect(body.html).toContain(`href="${APP_URL}/settings/account"`);
      expect(body.html).toContain(`${APP_URL}/settings/notifications`);
      expect(body.text).toContain(`${APP_URL}/settings/notifications`);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('notification emails', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestContext({ appUrl: APP_URL });
  });
  afterEach(() => ctx.close());

  const sentTo = (to: string) => ctx.notificationMail.filter((m) => m.to === to);
  const stateOf = async (type: string, userId = ctx.user.id) =>
    (
      await ctx.rawDb.query<{ email_state: string | null }>('SELECT email_state FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY id DESC LIMIT 1', [
        userId,
        type,
      ])
    ).rows[0]?.email_state;
  const login = (u: TestUser) => ctx.request('POST', '/api/auth/login', { email: u.email, password: TEST_PASSWORD });
  const fakeMailer = (sink: NotificationMail[], fail = false): Mailer => ({
    enabled: true,
    sendPasswordReset: async () => undefined,
    sendEmailVerification: async () => undefined,
    sendNotification: async (m) => {
      if (fail) throw new Error('SMTP down');
      sink.push(m);
    },
  });

  it('welcome and security notices go to the account’s own address right away, with links into the app', async () => {
    const welcome = sentTo(ctx.user.email);
    expect(welcome.map((m) => m.title)).toEqual(['أهلاً بك في مالي']);
    expect(welcome[0]!.link).toBe(`${APP_URL}/onboarding`);
    expect(welcome[0]!.preferencesLink).toBe(`${APP_URL}/settings/notifications`);

    expect((await login(ctx.user)).status).toBe(200);
    expect(sentTo(ctx.user.email).map((m) => m.title)).toContain('تسجيل دخول جديد إلى حسابك');

    expect(
      (await ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: 'another-pass-2', confirmPassword: 'another-pass-2' }))
        .status,
    ).toBe(200);
    expect(sentTo(ctx.user.email).map((m) => m.title)).toContain('تم تغيير كلمة المرور');
    expect(await stateOf('password_changed')).toBe('sent');
  });

  it('each account’s email preferences decide; progress and other reminders stay in the app', async () => {
    const prefs = (await ctx.get('/api/notifications/preferences')).body.data;
    await ctx.put('/api/notifications/preferences', { ...prefs, channels: undefined, emailSecurity: false, emailSummaries: true });
    ctx.notificationMail.length = 0;

    await login(ctx.user);
    expect(await stateOf('new_login')).toBe('skipped');

    for (const [category, type] of [
      ['certificates', 'certificate_maturity'],
      ['financial', 'monthly_summary'],
      ['financial', 'expense_reminder'],
      ['progress', 'level_up'],
      ['system', 'announcement'],
    ] as const) {
      await notify(ctx.rawDb, ctx.user.id, { category, type, title: `${category}:${type}`, message: 'm' });
    }
    const run = await deliverEmails(ctx.rawDb, fakeMailer(ctx.notificationMail), APP_URL);
    expect(ctx.notificationMail.map((m) => m.title)).toEqual(['financial:monthly_summary']);
    expect(run).toMatchObject({ enabled: true, sent: 1, failed: 0 });
    expect(await stateOf('certificate_maturity')).toBe('skipped'); // off by default
  });

  it('never emails notifications from before email existed, or ones too old to matter', async () => {
    await notify(ctx.rawDb, ctx.user.id, { category: 'security', type: 'legacy', title: 'legacy', message: 'm' });
    await ctx.rawDb.query(`UPDATE notifications SET email_state = NULL WHERE type = 'legacy'`);
    await notify(ctx.rawDb, ctx.user.id, { category: 'security', type: 'stale', title: 'stale', message: 'm' });
    await ctx.rawDb.query(`UPDATE notifications SET created_at = now() - interval '4 days' WHERE type = 'stale'`);
    const sink: NotificationMail[] = [];
    await deliverEmails(ctx.rawDb, fakeMailer(sink), APP_URL);
    expect(sink.map((m) => m.title)).not.toContain('legacy');
    expect(sink.map((m) => m.title)).not.toContain('stale');
    expect(await stateOf('legacy')).toBeNull();
    expect(await stateOf('stale')).toBe('skipped');
  });

  it('sends each email once, even with two runs at the same time', async () => {
    for (let i = 0; i < 5; i++) await notify(ctx.rawDb, ctx.user.id, { category: 'security', type: `s_${'abcde'[i]}`, title: `s_${'abcde'[i]}`, message: 'm' });
    const sink: NotificationMail[] = [];
    await Promise.all([deliverEmails(ctx.rawDb, fakeMailer(sink), APP_URL), deliverEmails(ctx.rawDb, fakeMailer(sink), APP_URL)]);
    await deliverEmails(ctx.rawDb, fakeMailer(sink), APP_URL);
    expect(sink.map((m) => m.title).sort()).toEqual(['s_a', 's_b', 's_c', 's_d', 's_e']);
  });

  it('a failed email never fails the action; it is marked failed and not retried in a loop', async () => {
    const down = await createTestContext({ appUrl: APP_URL, failNotificationMail: true });
    try {
      // Registering (welcome) and signing in (security notice) still succeed while the email provider is down.
      const res = await down.request('POST', '/api/auth/login', { email: down.user.email, password: TEST_PASSWORD });
      expect(res.status).toBe(200);
      const states = (
        await down.rawDb.query<{ type: string; email_state: string }>('SELECT type, email_state FROM notifications WHERE user_id = $1 ORDER BY id', [
          down.user.id,
        ])
      ).rows;
      expect(states).toEqual([
        { type: 'welcome', email_state: 'failed' },
        { type: 'new_login', email_state: 'failed' },
      ]);
      const sink: NotificationMail[] = [];
      await deliverEmails(down.rawDb, fakeMailer(sink), APP_URL);
      expect(sink).toHaveLength(0);
      const errors: unknown[] = [];
      await notify(down.rawDb, down.user.id, { category: 'security', type: 'a', title: 'a', message: 'm' });
      expect(await deliverEmails(down.rawDb, fakeMailer([], true), APP_URL, { onError: (e) => errors.push(e) })).toMatchObject({ sent: 0, failed: 1 });
      expect(errors).toHaveLength(1);
    } finally {
      await down.close();
    }
  });

  it('respects the daily cap; without an email provider nothing is claimed', async () => {
    for (let i = 0; i < 3; i++) await notify(ctx.rawDb, ctx.user.id, { category: 'security', type: `c_${'abc'[i]}`, title: `c_${'abc'[i]}`, message: 'm' });
    const sink: NotificationMail[] = [];
    const used = (await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE email_state = 'sent'`)).rows[0]!.n;
    await deliverEmails(ctx.rawDb, fakeMailer(sink), APP_URL, { dailyLimit: used + 1 });
    expect(sink).toHaveLength(1);
    const off = await deliverEmails(ctx.rawDb, { ...fakeMailer(sink), enabled: false }, APP_URL);
    expect(off).toEqual({ enabled: false, sent: 0, skipped: 0, failed: 0 });
    expect(await stateOf('c_c')).toBe('pending');
  });

  it('one account’s email never reaches another; suspended accounts get none', async () => {
    const b = await ctx.registerUser('b.email@example.com', testPhone());
    ctx.notificationMail.length = 0;
    await login(b);
    expect(ctx.notificationMail.length).toBeGreaterThan(0);
    expect(ctx.notificationMail.every((m) => m.to === b.email)).toBe(true);

    await ctx.rawDb.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [b.id]);
    await notify(ctx.rawDb, b.id, { category: 'security', type: 'after_suspend', title: 'x', message: 'm' });
    const sink: NotificationMail[] = [];
    await deliverEmails(ctx.rawDb, fakeMailer(sink), APP_URL);
    expect(sink.filter((m) => m.to === b.email)).toHaveLength(0);
    expect(await stateOf('after_suspend', b.id)).toBe('skipped');
  });

  it('admin announcements go by email only when asked; the daily job sends what is pending', async () => {
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const b = await ctx.registerUser('b.ann@example.com', testPhone());
    ctx.notificationMail.length = 0;

    expect((await ctx.post('/api/admin/announcements', { kind: 'announcement', title: 'بدون بريد', message: 'm' })).status).toBe(201);
    expect(ctx.notificationMail).toHaveLength(0);

    const res = await ctx.post('/api/admin/announcements', { kind: 'maintenance', title: 'صيانة الليلة', message: 'm', email: true });
    expect(res.status).toBe(201);
    expect(res.body.data.email).toMatchObject({ sent: 2 });
    expect(
      ctx.notificationMail
        .filter((m) => m.title === 'صيانة الليلة')
        .map((m) => m.to)
        .sort(),
    ).toEqual([b.email, ctx.user.email].sort());

    await notify(ctx.rawDb, b.id, { category: 'security', type: 'later', title: 'later', message: 'm' });
    const job = await ctx.app.inject({ method: 'GET', url: '/api/internal/daily-jobs', headers: { authorization: `Bearer ${TEST_CRON_SECRET}` } });
    expect(job.json().data.email).toMatchObject({ enabled: true, sent: 1 });
    expect(ctx.notificationMail.filter((m) => m.title === 'later').map((m) => m.to)).toEqual([b.email]);
  });
});
