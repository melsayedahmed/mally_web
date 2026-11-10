/**
 * Security hardening: brute-force and rate limits, sessions (expiry, listing,
 * revoking, IDOR on session ids), forged roles, cross-site requests, email
 * verification, account deletion, the security log (no secrets, no raw
 * addresses) and upload abuse.
 */
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeFileName } from '../src/import-export/files';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { TEST_PASSWORD, type TestContext, type TestContextOptions, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
const open = async (options: TestContextOptions = {}) => (ctx = await createTestContext(options));
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

const login = (email: string, password: string, ip = '10.7.0.1', userAgent?: string) =>
  ctx.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    remoteAddress: ip,
    ...(userAgent ? { headers: { 'user-agent': userAgent } } : {}),
  });
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie']).split(';')[0]!;
const as = (u: TestUser | string) => {
  const cookie = typeof u === 'string' ? u : u.cookie;
  return {
    get: (url: string) => ctx.request('GET', url, undefined, cookie),
    post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, cookie),
    del: (url: string) => ctx.request('DELETE', url, undefined, cookie),
  };
};
const events = async (kind?: string) =>
  (
    await ctx.rawDb.query<{ kind: string; user_id: number | null; subject_hash: string | null; client_hash: string | null; detail: Record<string, unknown> }>(
      `SELECT kind, user_id, subject_hash, client_hash, detail FROM security_events ${kind ? 'WHERE kind = $1' : ''} ORDER BY id`,
      kind ? [kind] : [],
    )
  ).rows;

describe('brute force and rate limits', () => {
  it('blocks repeated failed sign-ins with 429 + Retry-After, using configurable limits', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, login: { max: 3, windowSec: 600 } } });
    for (let i = 0; i < 3; i++) expect((await login(ctx.user.email, 'wrong-password-1')).statusCode).toBe(401);
    const blocked = await login(ctx.user.email, TEST_PASSWORD);
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(600);
    // Another client address is not affected.
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.7.0.2')).statusCode).toBe(200);
    expect((await events('rate_limited')).length).toBeGreaterThan(0);
  });

  it('a successful sign-in to one account does not reset the per-address failure count', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, login: { max: 4, windowSec: 600 } } });
    const other = await ctx.registerUser('victim@example.com', testPhone());
    for (let i = 0; i < 3; i++) await login(other.email, 'guess-password-' + i);
    expect((await login(ctx.user.email, TEST_PASSWORD)).statusCode).toBe(200);
    expect((await login(other.email, 'guess-password-9')).statusCode).toBe(401);
    expect((await login(other.email, 'guess-password-10')).statusCode).toBe(429);
  });

  it('limits failures per targeted email across many addresses', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, loginEmail: { max: 3, windowSec: 600 } } });
    for (let i = 0; i < 3; i++) await login(ctx.user.email, 'wrong-password-1', `10.8.0.${i + 1}`);
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.8.0.99')).statusCode).toBe(429);
  });

  it('rate-limits expensive routes per user (exports)', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, exports: { max: 2, windowSec: 600 } } });
    const url = '/api/exports?format=csv&scope=income&range=all';
    expect((await ctx.inject({ method: 'GET', url })).statusCode).toBe(200);
    expect((await ctx.inject({ method: 'GET', url })).statusCode).toBe(200);
    const third = await ctx.inject({ method: 'GET', url });
    expect(third.statusCode).toBe(429);
    expect(third.headers['retry-after']).toBeDefined();
    // Another user has their own budget.
    const b = await ctx.registerUser('b@example.com', testPhone());
    expect((await ctx.app.inject({ method: 'GET', url, headers: { cookie: b.cookie } })).statusCode).toBe(200);
  });

  it('wrong current passwords on password change are limited per user', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, passwordChange: { max: 2, windowSec: 600 } } });
    const change = (current: string) =>
      ctx.post('/api/account/change-password', { currentPassword: current, password: 'brand-new-pass-1', confirmPassword: 'brand-new-pass-1' });
    expect((await change('wrong-password-1')).status).toBe(400);
    expect((await change('wrong-password-2')).status).toBe(400);
    expect((await change(TEST_PASSWORD)).status).toBe(429);
  });
});

describe('authentication and authorization', () => {
  it('rejects missing, malformed and forged session cookies', async () => {
    await open();
    for (const cookie of [undefined, 'pfm_session=', 'pfm_session=abc', `pfm_session=${'A'.repeat(43)}`, "pfm_session=' OR 1=1 --"]) {
      expect((await ctx.request('GET', '/api/wallets', undefined, cookie)).status).toBe(401);
      expect((await ctx.request('GET', '/api/account/sessions', undefined, cookie)).status).toBe(401);
    }
  });

  it('ignores client-supplied user ids and roles; admin routes need a database admin', async () => {
    await open();
    const forged = await ctx.inject({ method: 'GET', url: '/api/admin/security-events', headers: { 'x-user-id': '1', 'x-role': 'admin' } });
    expect(forged.statusCode).toBe(403);
    expect((await ctx.get('/api/admin/security-events?role=admin')).status).toBe(403);
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    expect((await ctx.get('/api/admin/security-events')).status).toBe(200);
  });

  it('refuses state-changing requests from a foreign origin or a cross-site browser context', async () => {
    await open();
    const payload = { name: 'X', type: 'cash', openingBalance: '0.00', openingDate: '2026-01-01' };
    const foreign = await ctx.inject({ method: 'POST', url: '/api/wallets', payload, headers: { origin: 'https://evil.example' } });
    expect(foreign.statusCode).toBe(403);
    const crossSite = await ctx.inject({ method: 'POST', url: '/api/wallets', payload, headers: { 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.statusCode).toBe(403);
    const sameApp = await ctx.inject({ method: 'POST', url: '/api/wallets', payload, headers: { origin: 'http://localhost:5173', 'sec-fetch-site': 'same-site' } });
    expect(sameApp.statusCode).toBe(201);
    // Reads are never blocked by the check; nothing was created by the refused requests.
    const { rows } = await ctx.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM wallets WHERE name = 'X'`);
    expect(rows[0]!.n).toBe(1);
    expect((await events('request_rejected')).length).toBe(2);
  });

  it('rejects malformed input without a server error', async () => {
    await open();
    const bad = [
      ctx.inject({ method: 'POST', url: '/api/auth/login', payload: '{"email":', headers: { 'content-type': 'application/json' } }),
      ctx.inject({ method: 'POST', url: '/api/auth/login', payload: { email: { $ne: 1 }, password: ['x'] } }),
      ctx.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@b.co', password: 'x'.repeat(10_000) } }),
      ctx.inject({ method: 'DELETE', url: '/api/account/sessions/1%20OR%201=1' }),
      ctx.inject({ method: 'DELETE', url: '/api/account/sessions/-5' }),
      ctx.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token: "x' OR '1'='1" } }),
      ctx.inject({ method: 'GET', url: '/api/wallets/99999999999999999999' }),
    ];
    for (const res of await Promise.all(bad)) {
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(res.statusCode).toBeLessThan(500);
    }
  });
});

describe('sessions', () => {
  it('expire after the configured inactivity period', async () => {
    await open({ sessionIdleDays: 3 });
    expect((await ctx.get('/api/account')).status).toBe(200);
    await ctx.rawDb.query(`UPDATE sessions SET last_seen_at = now() - interval '4 days' WHERE user_id = $1`, [ctx.user.id]);
    expect((await ctx.get('/api/account')).status).toBe(401);
  });

  it('expire at their absolute expiry even when used', async () => {
    await open();
    await ctx.rawDb.query(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [ctx.user.id]);
    expect((await ctx.get('/api/account')).status).toBe(401);
  });

  it('lists only the account’s own sessions, with device but never tokens or addresses', async () => {
    await open();
    const phone = cookieOf(await login(ctx.user.email, TEST_PASSWORD, '10.7.1.1', 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36'));
    const b = await ctx.registerUser('b@example.com', testPhone());
    const res = await ctx.get('/api/account/sessions');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(res.body.data.some((s: { device: string | null }) => s.device?.includes('Android'))).toBe(true);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('10.7.1.1');
    expect(text).not.toContain(phone.split('=')[1]);
    expect(text).not.toMatch(/token/i);
    expect((await as(b).get('/api/account/sessions')).body.data).toHaveLength(1);
  });

  it('a user can revoke their own session, but another account’s session id is not found (IDOR)', async () => {
    await open();
    const b = await ctx.registerUser('b@example.com', testPhone());
    const bSession = (await as(b).get('/api/account/sessions')).body.data[0].id as number;
    expect((await ctx.del(`/api/account/sessions/${bSession}`)).status).toBe(404);
    expect((await as(b).get('/api/account')).status).toBe(200);

    const second = cookieOf(await login(ctx.user.email, TEST_PASSWORD));
    const mine = (await ctx.get('/api/account/sessions')).body.data as { id: number; current: boolean }[];
    const other = mine.find((s) => !s.current)!;
    expect((await ctx.del(`/api/account/sessions/${other.id}`)).status).toBe(200);
    expect((await as(second).get('/api/account')).status).toBe(401);
    expect((await ctx.get('/api/account')).status).toBe(200);
    expect((await events('session_revoked')).length).toBe(1);
  });

  it('revoking the current session signs it out; "sign out other devices" keeps only this one', async () => {
    await open();
    const s2 = cookieOf(await login(ctx.user.email, TEST_PASSWORD));
    const s3 = cookieOf(await login(ctx.user.email, TEST_PASSWORD));
    const b = await ctx.registerUser('b@example.com', testPhone());
    const res = await ctx.post('/api/account/sessions/revoke-others', {});
    expect(res.body.data.revoked).toBe(2);
    expect((await as(s2).get('/api/account')).status).toBe(401);
    expect((await as(s3).get('/api/account')).status).toBe(401);
    expect((await as(b).get('/api/account')).status).toBe(200);

    const current = (await ctx.get('/api/account/sessions')).body.data[0].id as number;
    const out = await ctx.request('DELETE', `/api/account/sessions/${current}`, undefined, ctx.user.cookie);
    expect(out.body.data.signedOut).toBe(true);
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    expect((await ctx.get('/api/account')).status).toBe(401);
  });

  it('changing the password ends every other session', async () => {
    await open();
    const other = cookieOf(await login(ctx.user.email, TEST_PASSWORD));
    const res = await ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: 'brand-new-pass-1', confirmPassword: 'brand-new-pass-1' });
    expect(res.status).toBe(200);
    expect((await as(other).get('/api/account')).status).toBe(401);
    expect((await ctx.get('/api/account')).status).toBe(200);
    expect((await login(ctx.user.email, TEST_PASSWORD)).statusCode).toBe(401);
    expect((await login(ctx.user.email, 'brand-new-pass-1')).statusCode).toBe(200);
    expect((await events('password_changed')).length).toBe(1);
  });
});

describe('email verification', () => {
  const tokenOf = (link: string) => link.split('#token=')[1]!;
  /** As if the last link was asked for over a minute ago (past the resend cooldown). */
  const ageLinks = () => ctx.rawDb.query("UPDATE email_verifications SET created_at = created_at - interval '2 minutes'");

  it('verifies the account’s email with a single-use link', async () => {
    await open();
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(false);
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(200);
    const mail = ctx.verificationMail[0]!;
    expect(mail.to).toBe(ctx.user.email);
    expect(mail.link).toMatch(/^http:\/\/localhost:5173\/verify-email#token=[A-Za-z0-9_-]{43}$/);
    // The token is stored hashed only.
    const { rows } = await ctx.rawDb.query<{ token_hash: string }>('SELECT token_hash FROM email_verifications');
    expect(rows[0]!.token_hash).not.toContain(tokenOf(mail.link));

    const first = await ctx.request('POST', '/api/auth/verify-email', { token: tokenOf(mail.link) });
    expect(first.status).toBe(200);
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(true);
    // The same link again: already confirmed, nothing changes (and it can't confirm anything else).
    const again = await ctx.request('POST', '/api/auth/verify-email', { token: tokenOf(mail.link) });
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ verified: true, alreadyVerified: true });
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(409);
  });

  it('a used link of an account that is no longer verified stays refused', async () => {
    await open();
    await ctx.post('/api/account/email-verification', {});
    const token = tokenOf(ctx.verificationMail[0]!.link);
    expect((await ctx.request('POST', '/api/auth/verify-email', { token })).status).toBe(200);
    await ctx.rawDb.query('UPDATE users SET email_verified_at = NULL WHERE id = $1', [ctx.user.id]);
    expect((await ctx.request('POST', '/api/auth/verify-email', { token })).status).toBe(400);
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(false);
  });

  it('asking for a link says where it went, and waits a minute before another', async () => {
    await open();
    const first = await ctx.post('/api/account/email-verification', {});
    expect(first.body.data).toEqual({ sent: true, email: ctx.user.email, expiresInHours: 48, resendAfterSeconds: 60 });
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(false); // asking never verifies
    const tooSoon = await ctx.inject({ method: 'POST', url: '/api/account/email-verification', payload: {} });
    expect(tooSoon.statusCode).toBe(429);
    expect(tooSoon.json().error.message).toBe('أُرسل إليك رابط تأكيد للتو. يمكنك طلب رابط جديد بعد دقيقة.');
    expect(Number(tooSoon.headers['retry-after'])).toBeGreaterThan(0);
    expect(ctx.verificationMail).toHaveLength(1);
    await ageLinks();
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(200);
    // Only the newest link works.
    expect((await ctx.request('POST', '/api/auth/verify-email', { token: tokenOf(ctx.verificationMail[0]!.link) })).status).toBe(400);
    expect((await ctx.request('POST', '/api/auth/verify-email', { token: tokenOf(ctx.verificationMail[1]!.link) })).status).toBe(200);
  });

  it('a provider failure: a clear message, nothing secret, no new link, the previous link still works', async () => {
    await open();
    await ctx.post('/api/account/email-verification', {});
    const previous = tokenOf(ctx.verificationMail[0]!.link);
    await ageLinks();
    const smtpError = Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted for sara@example.com'), { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' });
    ctx.failVerificationMail(smtpError);
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => void logged.push(String(m)));
    try {
      const res = await ctx.post('/api/account/email-verification', {});
      expect(res.status).toBe(502);
      expect(res.body.error).toEqual({ code: 'EMAIL_SEND_FAILED', message: 'تعذر إرسال رسالة التأكيد الآن. حاول مرة أخرى بعد قليل، وإن تكرر ذلك فتواصل مع الدعم.' });
      expect(JSON.stringify(res.body)).not.toMatch(/535|EAUTH|token|Password/);
    } finally {
      spy.mockRestore();
    }
    // The server log says why, without the address or a token.
    const line = logged.find((l) => l.includes('Verification email could not be sent'))!;
    expect(JSON.parse(line)).toMatchObject({ code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' });
    expect(line).not.toContain('sara@example.com');
    expect(line).not.toMatch(/#token=/);
    // No link was kept for the unsent email; the earlier one still confirms the address.
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM email_verifications WHERE user_id = $1', [ctx.user.id]);
    expect(rows[0]!.n).toBe(1);
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(false);
    const { rows: ev } = await ctx.rawDb.query<{ kind: string }>('SELECT kind FROM security_events WHERE user_id = $1 ORDER BY id', [ctx.user.id]);
    expect(ev.map((e) => e.kind)).toContain('email_verification_failed');
    ctx.failVerificationMail(null);
    expect((await ctx.request('POST', '/api/auth/verify-email', { token: previous })).status).toBe(200);
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(true);
  });

  it('rejects unknown and expired links, and links issued for a previous email', async () => {
    await open();
    expect((await ctx.request('POST', '/api/auth/verify-email', { token: 'A'.repeat(43) })).status).toBe(400);
    await ctx.post('/api/account/email-verification', {});
    await ctx.rawDb.query(`UPDATE email_verifications SET expires_at = now() - interval '1 minute'`);
    expect((await ctx.request('POST', '/api/auth/verify-email', { token: tokenOf(ctx.verificationMail[0]!.link) })).status).toBe(410);

    await ctx.rawDb.query('DELETE FROM login_attempts');
    await ageLinks();
    await ctx.post('/api/account/email-verification', {});
    await ctx.rawDb.query(`UPDATE users SET email = 'changed@example.com' WHERE id = $1`, [ctx.user.id]);
    expect((await ctx.request('POST', '/api/auth/verify-email', { token: tokenOf(ctx.verificationMail[1]!.link) })).status).toBe(400);
    expect((await ctx.get('/api/account')).body.data.emailVerified).toBe(false);
  });

  it('limits verification emails and says so honestly when email is not configured', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, verifyEmailSend: { max: 2, windowSec: 3600 } } });
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(200);
    await ageLinks();
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(200);
    await ageLinks();
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(429);
    expect(ctx.verificationMail).toHaveLength(2);
    await ctx.close();

    await open({ mailerEnabled: false });
    expect((await ctx.post('/api/account/email-verification', {})).status).toBe(503);
    expect((await ctx.get('/api/config')).body.data.features.email).toBe(false);
  });
});

describe('account deletion', () => {
  const remove = (u: TestUser, password: string, confirmation = 'حذف حسابي') => as(u).post('/api/account/delete', { password, confirmation });

  it('needs the password and the typed confirmation', async () => {
    await open();
    expect((await remove(ctx.user, TEST_PASSWORD, 'delete')).status).toBe(400);
    expect((await remove(ctx.user, 'wrong-password-1')).status).toBe(400);
    expect((await ctx.get('/api/account')).status).toBe(200);
  });

  it('deletes only the account’s own data and ends its sessions', async () => {
    await open();
    const b = await ctx.registerUser('b@example.com', testPhone());
    for (const u of [ctx.user, b]) {
      const w = await ctx.request('POST', '/api/wallets', { name: 'محفظة', type: 'cash', openingBalance: '500.00', openingDate: '2026-01-01' }, u.cookie);
      expect(w.status).toBe(201);
    }
    const bWallets = await as(b).get('/api/wallets');
    const res = await remove(ctx.user, TEST_PASSWORD);
    expect(res.status).toBe(200);
    expect((await ctx.get('/api/account')).status).toBe(401);
    expect((await login(ctx.user.email, TEST_PASSWORD)).statusCode).toBe(401);
    const left = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM wallets WHERE user_id = $1', [ctx.user.id]);
    expect(left.rows[0]!.n).toBe(0);
    expect((await ctx.rawDb.query('SELECT 1 FROM users WHERE id = $1', [ctx.user.id])).rows).toHaveLength(0);
    // The other account is untouched.
    expect((await as(b).get('/api/wallets')).body).toEqual(bWallets.body);
    // The event survives the account (no foreign key), without the email in clear.
    const deleted = await events('account_deleted');
    expect(deleted).toHaveLength(1);
    expect(JSON.stringify(deleted)).not.toContain(ctx.user.email);
  });

  it('the last administrator cannot delete their account', async () => {
    await open();
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    expect((await remove(ctx.user, TEST_PASSWORD)).status).toBe(409);
    const second = await ctx.registerUser('admin2@example.com', testPhone());
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [second.id]);
    expect((await remove(ctx.user, TEST_PASSWORD)).status).toBe(200);
  });

  it('wrong-password deletion attempts are rate limited', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, accountDelete: { max: 2, windowSec: 600 } } });
    await remove(ctx.user, 'wrong-password-1');
    await remove(ctx.user, 'wrong-password-2');
    expect((await remove(ctx.user, TEST_PASSWORD)).status).toBe(429);
    expect((await ctx.get('/api/account')).status).toBe(200);
  });
});

describe('security log', () => {
  it('records events without passwords, tokens, raw addresses or unknown emails', async () => {
    await open();
    await login(ctx.user.email, 'secret-wrong-pass-1', '203.0.113.77');
    await login('stranger@example.com', 'secret-wrong-pass-2', '203.0.113.77');
    await login(ctx.user.email, TEST_PASSWORD, '203.0.113.77');
    await ctx.request('POST', '/api/auth/forgot-password', { email: ctx.user.email });
    const resetToken = ctx.mail[0]!.link.split('#token=')[1]!;

    const rows = await events();
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(['registered', 'login_failed', 'login_succeeded', 'password_reset_requested']));
    const text = JSON.stringify(rows);
    for (const secret of ['secret-wrong-pass', TEST_PASSWORD, '203.0.113.77', 'stranger@example.com', resetToken]) expect(text).not.toContain(secret);
    const failed = rows.filter((r) => r.kind === 'login_failed');
    expect(failed[0]!.user_id).toBe(ctx.user.id);
    expect(failed[1]!.user_id).toBeNull();
    expect(failed[1]!.subject_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(failed[0]!.client_hash).toBe(failed[1]!.client_hash);
  });

  it('is readable by administrators only, and the app role cannot alter it', async () => {
    await open();
    expect((await ctx.get('/api/admin/security-events')).status).toBe(403);
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const res = await ctx.get('/api/admin/security-events?kind=registered');
    expect(res.status).toBe(200);
    expect(res.body.data.every((e: { kind: string }) => e.kind === 'registered')).toBe(true);
    await expect(ctx.db.query('SELECT * FROM security_events')).rejects.toThrow();
    await expect(ctx.db.query('DELETE FROM security_events')).rejects.toThrow();
  });
});

describe('upload abuse', () => {
  const analyze = (body: Buffer, fileName: string) =>
    ctx.inject({ method: 'POST', url: `/api/imports/analyze?fileName=${encodeURIComponent(fileName)}`, payload: body, headers: { 'content-type': 'application/octet-stream' } });

  it('strips folders and control characters from file names', () => {
    expect(safeFileName('../../etc/passwd.csv')).toBe('passwd.csv');
    expect(safeFileName('C:\\Users\\x\\data.xlsx')).toBe('data.xlsx');
    expect(safeFileName('a\u0000b\u202e.csv')).toBe('ab.csv');
    expect(safeFileName('../')).toBe('file');
    expect(safeFileName('x'.repeat(400) + '.csv')).toHaveLength(255);
  });

  it('stores the sanitized name for an uploaded file', async () => {
    await open();
    const res = await analyze(Buffer.from('التاريخ,المبلغ\n2026-01-01,10\n'), '../../secret/حساب.csv');
    expect(res.statusCode).toBe(200);
    expect(res.json().data.file.name).toBe('حساب.csv');
  });

  it('rejects archives that unpack to an excessive size (zip bomb) and disguised files', async () => {
    await open();
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file('xl/worksheets/sheet1.xml', Buffer.alloc(70 * 1024 * 1024, 0x20));
    const bomb = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const res = await analyze(bomb, 'bomb.xlsx');
    expect(res.statusCode).toBe(400);

    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]);
    expect((await analyze(exe, 'report.xlsx')).statusCode).toBe(400);
    expect((await analyze(Buffer.from('<script>alert(1)</script>'), 'x.html')).statusCode).toBe(400);
  }, 60_000);

  it('rejects uploads without being signed in', async () => {
    await open();
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/imports/analyze?fileName=a.csv',
      payload: Buffer.from('a,b\n1,2\n'),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(res.statusCode).toBe(401);
  });
});
