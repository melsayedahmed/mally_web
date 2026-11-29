import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, ConfigError } from '../src/config';
import { hashToken, readCookie } from '../src/lib/auth';
import { TEST_PASSWORD, type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const register = (body: Record<string, unknown>, ip = '10.1.0.1') =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/register', payload: body, remoteAddress: ip });
const login = (email: string, password: string, ip = '10.2.0.1') =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, remoteAddress: ip });
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie']).split(';')[0]!;
const session = async (cookie?: string) => (await ctx.request('GET', '/api/auth/session', undefined, cookie)).body.data;
const tokenFromMail = () => /#token=([A-Za-z0-9_-]{43})$/.exec(ctx.mail.at(-1)!.link)![1]!;

describe('registration', () => {
  it('creates the account, signs it in and gives it a private starter workspace', async () => {
    const res = await register({ email: '  New.User@Example.com ', phone: '010 2345 6789', password: 'abc12345', confirmPassword: 'abc12345' });
    expect(res.statusCode).toBe(201);
    const user = res.json().data.user;
    expect(user).toMatchObject({ email: 'new.user@example.com', phone: '+201023456789' });
    const cookie = cookieOf(res);
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await session(cookie)).user.email).toBe('new.user@example.com');

    // Same starter categories / sources / wallets as before accounts, owned by this user only.
    const wallets = (await ctx.request('GET', '/api/wallets', undefined, cookie)).body.data;
    expect((wallets.items ?? wallets).map((w: { name: string }) => w.name).sort()).toEqual(['إنستاباي', 'فودافون كاش', 'فوري', 'كاش'].sort());
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_categories WHERE user_id = $1 AND is_system', [user.id]);
    expect(rows[0]!.n).toBe(1);
  });

  it('validates email, phone, password strength and confirmation (field messages)', async () => {
    const res = await register({ email: 'not-an-email', phone: '123', password: 'short', confirmPassword: 'other' });
    expect(res.statusCode).toBe(400);
    const fields = res.json().error.fields;
    expect(Object.keys(fields).sort()).toEqual(['email', 'password', 'phone'].sort());
    const weak = await register({ email: 'a@b.co', phone: testPhone(), password: 'onlyletters', confirmPassword: 'onlyletters' });
    expect(weak.json().error.fields.password).toMatch(/حرف واحد ورقم/);
    const mismatch = await register({ email: 'a@b.co', phone: testPhone(), password: 'abc12345', confirmPassword: 'abc12346' });
    expect(mismatch.json().error.fields).toEqual({ confirmPassword: 'كلمتا المرور غير متطابقتين' });
  });

  it('rejects a duplicate email (any letter case) and a duplicate phone (any spelling)', async () => {
    const phone = testPhone(); // 010XXXXXXXX
    expect((await register({ email: 'dup@example.com', phone, password: 'abc12345', confirmPassword: 'abc12345' })).statusCode).toBe(201);
    const sameEmail = await register({ email: 'DUP@example.com', phone: testPhone(), password: 'abc12345', confirmPassword: 'abc12345' });
    expect(sameEmail.statusCode).toBe(409);
    expect(sameEmail.json().error.fields.email).toBe('هذا البريد الإلكتروني مسجل بالفعل');
    const samePhone = await register({ email: 'other@example.com', phone: `+20${phone.slice(1)}`, password: 'abc12345', confirmPassword: 'abc12345' });
    expect(samePhone.statusCode).toBe(409);
    expect(samePhone.json().error.fields.phone).toBe('رقم الموبايل هذا مسجل بالفعل');
  });

  it('stores only a scrypt hash of the password and only a hash of the session token', async () => {
    const { rows } = await ctx.rawDb.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [ctx.user.id]);
    expect(rows[0]!.password_hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(rows[0]!.password_hash).not.toContain(TEST_PASSWORD);
    const token = readCookie(ctx.user.cookie, 'pfm_session')!;
    const sessions = await ctx.rawDb.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE user_id = $1', [ctx.user.id]);
    expect(sessions.rows.map((s) => s.token_hash)).toEqual([hashToken(token)]);
  });
});

describe('sign-in, session and sign-out', () => {
  it('rejects a wrong password and an unknown email with the same message (no enumeration)', async () => {
    const wrong = await login(ctx.user.email, 'wrong-password-1');
    const unknown = await login('nobody@example.com', 'wrong-password-1');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(wrong.json().error.code).toBe('INVALID_CREDENTIALS');
    expect(wrong.headers['set-cookie']).toBeUndefined();
  });

  it('signs in (email in any case), persists across requests and signs out server-side', async () => {
    const res = await login('USER.A@example.com', TEST_PASSWORD);
    expect(res.statusCode).toBe(200);
    const cookie = cookieOf(res);
    expect((await session(cookie)).authenticated).toBe(true);
    expect((await ctx.request('GET', '/api/wallets', undefined, cookie)).status).toBe(200);

    const out = await ctx.request('POST', '/api/auth/logout', {}, cookie);
    expect(String(out.headers['set-cookie'])).toMatch(/pfm_session=;.*Max-Age=0/);
    // The old cookie is dead even if a client keeps sending it.
    expect((await ctx.request('GET', '/api/wallets', undefined, cookie)).status).toBe(401);
    expect(await session(cookie)).toEqual({ authenticated: false, user: null });
  });

  it('expired sessions are rejected', async () => {
    await ctx.rawDb.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [ctx.user.id]);
    const res = await ctx.get('/api/wallets');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('protects every data route; only health, session and the sign-in flows are public', async () => {
    for (const url of ['/api/wallets', '/api/config', '/api/income?year=2026&month=10', '/api/gold', '/api/certificates', '/api/reports/monthly?year=2026&month=10', '/api/dashboard/overview?year=2026&month=10', '/api/account', '/api/gold/1', '/api/nope']) {
      expect((await ctx.request('GET', url)).status, url).toBe(401);
    }
    for (const url of ['/api/health', '/api/auth/session']) expect((await ctx.request('GET', url)).status, url).toBe(200);
    // A forged cookie is just "signed out".
    expect((await ctx.request('GET', '/api/wallets', undefined, 'pfm_session=forged-token-forged-token-forged-token-forg')).status).toBe(401);
  });

  it('throttles password guessing per address (shared through the database)', async () => {
    for (let i = 0; i < 10; i++) expect((await login(ctx.user.email, `guess-${i}x`, '10.9.9.9')).statusCode).toBe(401);
    const blocked = await login(ctx.user.email, TEST_PASSWORD, '10.9.9.9');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('TOO_MANY_ATTEMPTS');
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.9.9.10')).statusCode).toBe(200);
  });
});

describe('forgot / reset password', () => {
  const forgot = (email: string) => ctx.request('POST', '/api/auth/forgot-password', { email });

  it('answers the same for known and unknown emails; only a real account gets an email', async () => {
    const unknown = await forgot('nobody@example.com');
    expect(ctx.mail).toHaveLength(0);
    const known = await forgot(ctx.user.email);
    expect(known.status).toBe(unknown.status);
    expect(known.body).toEqual(unknown.body);
    expect(ctx.mail).toHaveLength(1);
    expect(ctx.mail[0]!.to).toBe(ctx.user.email);
    // Token in the URL fragment: never sent to a server or written to access logs.
    expect(ctx.mail[0]!.link).toMatch(/^http:\/\/localhost:5173\/reset-password#token=[A-Za-z0-9_-]{43}$/);
    const { rows } = await ctx.rawDb.query<{ token_hash: string }>('SELECT token_hash FROM password_resets');
    expect(rows.map((r) => r.token_hash)).toEqual([hashToken(tokenFromMail())]);
  });

  it('resets the password with the emailed link, signs out every session, and the link works once', async () => {
    await forgot(ctx.user.email);
    const token = tokenFromMail();
    expect((await ctx.request('POST', '/api/auth/reset-password/check', { token })).status).toBe(200);

    const weak = await ctx.request('POST', '/api/auth/reset-password', { token, password: 'weak', confirmPassword: 'weak' });
    expect(weak.status).toBe(400);
    const res = await ctx.request('POST', '/api/auth/reset-password', { token, password: 'brand-new-pass-9', confirmPassword: 'brand-new-pass-9' });
    expect(res.status).toBe(200);

    expect((await ctx.get('/api/wallets')).status).toBe(401); // existing session revoked
    expect((await login(ctx.user.email, TEST_PASSWORD)).statusCode).toBe(401);
    expect((await login(ctx.user.email, 'brand-new-pass-9')).statusCode).toBe(200);

    const again = await ctx.request('POST', '/api/auth/reset-password', { token, password: 'another-pass-9', confirmPassword: 'another-pass-9' });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('RESET_LINK_INVALID');
  });

  it('rejects expired and forged links with clear codes', async () => {
    await forgot(ctx.user.email);
    const token = tokenFromMail();
    await ctx.rawDb.query(`UPDATE password_resets SET expires_at = now() - interval '1 minute'`);
    const expired = await ctx.request('POST', '/api/auth/reset-password/check', { token });
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe('RESET_LINK_EXPIRED');
    const forged = await ctx.request('POST', '/api/auth/reset-password/check', { token: 'x'.repeat(43) });
    expect(forged.body.error.code).toBe('RESET_LINK_INVALID');
    expect((await ctx.request('POST', '/api/auth/reset-password/check', { token: 'short' })).status).toBe(400);
  });

  it('only the newest link works', async () => {
    await forgot(ctx.user.email);
    const first = tokenFromMail();
    await forgot(ctx.user.email);
    expect((await ctx.request('POST', '/api/auth/reset-password/check', { token: first })).body.error.code).toBe('RESET_LINK_INVALID');
  });
});

describe('account settings', () => {
  it('shows the profile and updates the phone (duplicates refused)', async () => {
    const me = (await ctx.get('/api/account')).body.data;
    expect(me).toMatchObject({ id: ctx.user.id, email: ctx.user.email });
    expect(Number.isNaN(Date.parse(me.createdAt))).toBe(false);
    const other = await ctx.registerUser('other@example.com', testPhone());
    const otherPhone = (await ctx.request('GET', '/api/account', undefined, other.cookie)).body.data.phone;
    const dup = await ctx.patch('/api/account', { phone: otherPhone, currentPassword: TEST_PASSWORD });
    expect(dup.status).toBe(409);
    // The current password is required (SEC-15): missing or wrong → refused, phone unchanged.
    expect((await ctx.patch('/api/account', { phone: '+201511112222' })).status).toBe(400);
    const wrong = await ctx.patch('/api/account', { phone: '+201511112222', currentPassword: 'wrong-password-1' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.fields.currentPassword).toBeTruthy();
    expect((await ctx.get('/api/account')).body.data.phone).toBe(me.phone);
    const ok = await ctx.patch('/api/account', { phone: '+201511112222', currentPassword: TEST_PASSWORD });
    expect(ok.body.data.phone).toBe('+201511112222');
  });

  it('changes the password: needs the current one, signs out other sessions, keeps this one', async () => {
    const otherDevice = cookieOf(await login(ctx.user.email, TEST_PASSWORD));
    const wrong = await ctx.post('/api/account/change-password', { currentPassword: 'nope-nope-1', password: 'new-pass-77', confirmPassword: 'new-pass-77' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.fields.currentPassword).toBe('كلمة المرور الحالية غير صحيحة');
    const same = await ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD });
    expect(same.status).toBe(400);

    const res = await ctx.post('/api/account/change-password', { currentPassword: TEST_PASSWORD, password: 'new-pass-77', confirmPassword: 'new-pass-77' });
    expect(res.status).toBe(200);
    expect(res.body.data.passwordChangedAt).toBeTruthy();
    expect((await ctx.get('/api/wallets')).status).toBe(200); // this session stays
    expect((await ctx.request('GET', '/api/wallets', undefined, otherDevice)).status).toBe(401); // others revoked
    expect((await login(ctx.user.email, 'new-pass-77')).statusCode).toBe(200);
  });
});

describe('deployment configuration', () => {
  it('Vercel: needs a database; derives the reset-link origin from the production domain', () => {
    const config = loadConfig({ VERCEL: '1', DATABASE_URL: 'postgres://u:p@db/app', VERCEL_PROJECT_PRODUCTION_URL: 'app.example.com', SECURITY_LOG_SECRET: 'test-security-log-secret-0123456789abcdef', MFA_ENCRYPTION_KEY: 'ab'.repeat(32) });
    expect(config.appUrl).toBe('https://app.example.com');
    expect(config.production).toBe(true);
    expect(() => loadConfig({ VERCEL: '1' })).toThrow(ConfigError);
    expect(() => loadConfig({ VERCEL: '1', DATABASE_URL: 'postgres://x/y', APP_URL: 'not a url' })).toThrow(/APP_URL/);
  });

  it('local development needs nothing', () => {
    const config = loadConfig({});
    expect(config.appUrl).toBe('http://localhost:5173');
    expect(config.production).toBe(false);
  });
});

describe('account name', () => {
  it('the signed-in user sets, changes and clears their own full name and display name', async () => {
    const res = await ctx.patch('/api/account/name', { fullName: '  محاب محمد السيد ', displayName: 'محاب' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ fullName: 'محاب محمد السيد', displayName: 'محاب' });
    // Omitted fields are left as they are; empty clears.
    expect((await ctx.patch('/api/account/name', { displayName: '' })).body.data).toMatchObject({ fullName: 'محاب محمد السيد', displayName: null });
    expect((await ctx.get('/api/account')).body.data).toMatchObject({ fullName: 'محاب محمد السيد', displayName: null });
  });

  it('validates length, only changes the caller, and needs a session', async () => {
    const tooLong = await ctx.patch('/api/account/name', { fullName: 'x'.repeat(101) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.fields.fullName).toBeTruthy();
    const other = await ctx.registerUser('name.other@example.com', testPhone());
    await ctx.patch('/api/account/name', { displayName: 'أنا', userId: other.id, id: other.id, email: 'x@example.com' });
    const { rows } = await ctx.rawDb.query<{ email: string; display_name: string | null }>('SELECT email, display_name FROM users ORDER BY id');
    expect(rows).toEqual([
      { email: ctx.user.email, display_name: 'أنا' },
      { email: 'name.other@example.com', display_name: null },
    ]);
    expect((await ctx.request('PATCH', '/api/account/name', { displayName: 'x' })).status).toBe(401);
  });
});
