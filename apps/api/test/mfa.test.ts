/**
 * Two-factor sign-in (security audit 2026-11-29, H4; migration 0125): enrolment, the sign-in's second step,
 * recovery codes, guessing limits, administrators' enforcement and re-checks, and that nothing goes around it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { configureSecretBox } from '../src/lib/secret-box';
import { base32Decode, base32Encode, hotp, matchTotp, stepAt } from '../src/lib/totp';
import { operatorReset } from '../src/services/mfa.service';
import { TEST_PASSWORD, type TestContext, type TestContextOptions, createTestContext } from './helpers';

let ctx: TestContext;
const open = async (o: TestContextOptions = {}) => (ctx = await createTestContext(o));
afterEach(async () => {
  configureSecretBox({});
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

const now = () => Date.now() / 1000;
/** The authenticator app: the code of the current step (+offset steps). */
const codeFor = (secret: string, offset = 0) => hotp(base32Decode(secret), stepAt(now()) + offset);
const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const list = (Array.isArray(raw) ? raw : raw ? [String(raw)] : []) as string[];
  return list.find((c) => c.startsWith('pfm_session='))?.split(';')[0];
};
const login = (email = ctx.user.email, password = TEST_PASSWORD, ip = '10.40.0.1') =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, remoteAddress: ip });
const second = (payload: Record<string, unknown>, ip = '10.40.0.1') => ctx.app.inject({ method: 'POST', url: '/api/auth/mfa', payload, remoteAddress: ip });
const as = (cookie: string) => ({
  get: (url: string) => ctx.request('GET', url, undefined, cookie),
  post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, cookie),
});

/** Turn two-factor sign-in on for the context's user (with its own session); returns the secret and codes. */
async function enrol(cookie = ctx.user.cookie) {
  const setup = await as(cookie).post('/api/account/mfa/setup', { password: TEST_PASSWORD });
  expect(setup.status).toBe(200);
  const secret = setup.body.data.secret as string;
  const enabled = await as(cookie).post('/api/account/mfa/enable', { code: codeFor(secret) });
  expect(enabled.status).toBe(200);
  return { secret, recoveryCodes: enabled.body.data.recoveryCodes as string[] };
}

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors and accepts only the neighbouring steps', () => {
    const secret = Buffer.from('12345678901234567890');
    const vectors: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
    for (const [t, want] of vectors) expect(hotp(secret, Math.floor(t / 30), 8)).toBe(want);
    const b32 = base32Encode(secret);
    expect(base32Decode(b32).equals(secret)).toBe(true);
    const t = 1111111109;
    expect(matchTotp(b32, hotp(secret, stepAt(t)), t)).toBe(stepAt(t));
    expect(matchTotp(b32, hotp(secret, stepAt(t) + 1), t)).toBe(stepAt(t) + 1);
    expect(matchTotp(b32, hotp(secret, stepAt(t) - 1), t)).toBe(stepAt(t) - 1);
    expect(matchTotp(b32, hotp(secret, stepAt(t) + 2), t)).toBeNull();
    expect(matchTotp(b32, 'abcdef', t)).toBeNull();
  });
});

describe('enrolment', () => {
  it('needs the password, then a first code; gives 10 single-use recovery codes; signs out every other session', async () => {
    await open();
    const other = cookieOf(await login())!;
    expect((await ctx.post('/api/account/mfa/setup', { password: 'wrong-password-1' })).status).toBe(400);
    const setup = await ctx.post('/api/account/mfa/setup', { password: TEST_PASSWORD });
    expect(setup.body.data.otpauthUri).toMatch(/^otpauth:\/\/totp\/Mally%3Auser\.a%40example\.com\?secret=[A-Z2-7]{32}&issuer=Mally/);
    expect((await ctx.get('/api/account/mfa')).body.data).toMatchObject({ enabled: false });
    expect((await ctx.post('/api/account/mfa/enable', { code: '000000' })).status).toBe(400);
    const enabled = await ctx.post('/api/account/mfa/enable', { code: codeFor(setup.body.data.secret) });
    expect(enabled.status).toBe(200);
    expect(enabled.body.data.recoveryCodes).toHaveLength(10);
    for (const c of enabled.body.data.recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    expect((await ctx.get('/api/account/mfa')).body.data).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
    // The session that enrolled stays; the one opened with the password alone does not.
    expect((await as(other).get('/api/wallets')).status).toBe(401);
    expect((await ctx.get('/api/wallets')).status).toBe(200);
  });

  it('stores the secret encrypted, bound to its account, and recovery codes only as hashes', async () => {
    await open();
    const { secret, recoveryCodes } = await enrol();
    const { rows } = await ctx.rawDb.query<{ secret_enc: string }>('SELECT secret_enc FROM user_mfa WHERE user_id = $1', [ctx.user.id]);
    expect(rows[0]!.secret_enc).toMatch(/^v1\.[0-9a-f]{8}\./);
    expect(rows[0]!.secret_enc).not.toContain(secret);
    const codes = await ctx.rawDb.query<{ code_hash: string }>('SELECT code_hash FROM user_mfa_recovery_codes WHERE user_id = $1', [ctx.user.id]);
    expect(codes.rows).toHaveLength(10);
    for (const r of codes.rows) for (const c of recoveryCodes) expect(r.code_hash).not.toContain(c.replace('-', ''));
    // Copied onto another account, the sealed secret is useless (its account is part of the encryption).
    const b = await ctx.registerUser('b@example.com', '+201055500077');
    await ctx.rawDb.query('INSERT INTO user_mfa (user_id, secret_enc, enabled_at) VALUES ($1, $2, now())', [b.id, rows[0]!.secret_enc]);
    const challenge = (await login('b@example.com')).json().data.mfaChallenge;
    expect((await second({ challenge, code: codeFor(secret) })).statusCode).toBe(500);
  });
});

describe('signing in', () => {
  it('a right password gives a challenge, not a session; the code completes it; a code works once', async () => {
    await open();
    const { secret } = await enrol();
    const first = await login();
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ authenticated: false, user: null });
    expect(first.json().data.mfaChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.headers['set-cookie']).toBeUndefined();
    const done = await second({ challenge: first.json().data.mfaChallenge, code: codeFor(secret, 1) });
    expect(done.statusCode).toBe(200);
    expect(done.json().data.authenticated).toBe(true);
    const cookie = cookieOf(done)!;
    expect((await as(cookie).get('/api/wallets')).status).toBe(200);
    // The same code (or an older step) cannot be used again.
    const again = (await login()).json().data.mfaChallenge;
    expect((await second({ challenge: again, code: codeFor(secret, 1) })).statusCode).toBe(400);
    expect((await second({ challenge: again, code: codeFor(secret, 0) })).statusCode).toBe(400);
    // A wrong password never reaches the second step.
    expect((await login(ctx.user.email, 'wrong-password-1')).statusCode).toBe(401);
  });

  it('a recovery code works once, and the member is told', async () => {
    await open();
    const { recoveryCodes } = await enrol();
    const c1 = (await login()).json().data.mfaChallenge;
    expect((await second({ challenge: c1, recoveryCode: recoveryCodes[0]!.toLowerCase() })).statusCode).toBe(200);
    const c2 = (await login()).json().data.mfaChallenge;
    expect((await second({ challenge: c2, recoveryCode: recoveryCodes[0] })).statusCode).toBe(400);
    expect((await ctx.get('/api/account/mfa')).body.data.recoveryCodesLeft).toBe(9);
    const { rows } = await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'mfa_recovery_code_used'`, [ctx.user.id]);
    expect(rows[0]!.n).toBe(1);
  });

  it('guessing is limited: per challenge (5 tries), per account, and a challenge expires', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, mfa: { max: 7, windowSec: 900 } } });
    const { secret } = await enrol();
    const c1 = (await login()).json().data.mfaChallenge;
    for (let i = 0; i < 5; i++) expect((await second({ challenge: c1, code: '000000' })).statusCode).toBe(400);
    // The sixth try on that challenge is refused even with the right code.
    expect((await second({ challenge: c1, code: codeFor(secret) })).statusCode).toBe(401);
    // The account's own limit (7) stops a fresh challenge after two more failures.
    const c2 = (await login()).json().data.mfaChallenge;
    for (let i = 0; i < 2; i++) expect((await second({ challenge: c2, code: '111111' })).statusCode).toBe(400);
    expect((await second({ challenge: c2, code: codeFor(secret) })).statusCode).toBe(429);
    // Expired challenges are refused.
    await ctx.rawDb.query('DELETE FROM login_attempts');
    const c3 = (await login()).json().data.mfaChallenge;
    await ctx.rawDb.query(`UPDATE mfa_challenges SET expires_at = now() - interval '1 second'`);
    expect((await second({ challenge: c3, code: codeFor(secret) })).statusCode).toBe(401);
  });

  it('a password reset does not turn it off: the next sign-in still asks for the code', async () => {
    await open();
    await enrol();
    await ctx.app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: ctx.user.email } });
    const token = ctx.mail.at(-1)!.link.split('#token=')[1]!;
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, password: 'brand-new-pass-1', confirmPassword: 'brand-new-pass-1' } })).statusCode).toBe(200);
    const res = await login(ctx.user.email, 'brand-new-pass-1');
    expect(res.json().data.mfaChallenge).toBeTruthy();
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('turning it off needs the password and a second factor', async () => {
    await open();
    const { secret } = await enrol();
    expect((await ctx.post('/api/account/mfa/disable', { password: TEST_PASSWORD, code: '000000' })).status).toBe(400);
    expect((await ctx.post('/api/account/mfa/disable', { password: 'wrong-password-1', code: codeFor(secret, 1) })).status).toBe(400);
    expect((await ctx.post('/api/account/mfa/disable', { password: TEST_PASSWORD, code: codeFor(secret, 1) })).status).toBe(200);
    const res = await login();
    expect(res.json().data.authenticated).toBe(true);
  });

  it('the server operator can remove it (lost phone and codes): signed out everywhere, logged, notified', async () => {
    await open();
    await enrol();
    expect(await operatorReset(ctx.rawDb, 'USER.A@example.com')).toEqual({ userId: ctx.user.id });
    expect((await ctx.get('/api/wallets')).status).toBe(401);
    expect((await login()).json().data.authenticated).toBe(true);
    const { rows } = await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM security_events WHERE kind = 'mfa_reset_by_operator' AND user_id = $1`, [ctx.user.id]);
    expect(rows[0]!.n).toBe(1);
  });
});

describe('administrators', () => {
  const adminCtx = async () => {
    await open({ adminMfaRequired: true });
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
  };

  it('need it for every admin route; enrolling is always possible (never locked out)', async () => {
    await adminCtx();
    const refused = await ctx.get('/api/admin/overview');
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');
    // The account's own pages (including enrolment) keep working.
    expect((await ctx.get('/api/account/mfa')).body.data).toMatchObject({ enabled: false, required: true });
    await enrol();
    expect((await ctx.get('/api/admin/overview')).status).toBe(200);
  });

  it('a session that did not prove the second factor is refused; changes and support data need a recent one', async () => {
    await adminCtx();
    const member = await ctx.registerUser('member@example.com', '+201055500088');
    const { secret } = await enrol();
    // Signed in with the code: fine for reading.
    const c = (await login()).json().data.mfaChallenge;
    const cookie = cookieOf(await second({ challenge: c, code: codeFor(secret, 1) }))!;
    expect((await as(cookie).get('/api/admin/users')).status).toBe(200);
    // 20 minutes later: reading still works, a change or an account's support data asks again.
    await ctx.rawDb.query(`UPDATE sessions SET mfa_at = now() - interval '20 minutes'`);
    expect((await as(cookie).get('/api/admin/users')).status).toBe(200);
    const change = await as(cookie).post('/api/admin/announcements', { kind: 'announcement', title: 'Hello there', message: 'A message for everyone', email: false });
    expect(change.status).toBe(403);
    expect(change.body.error.code).toBe('MFA_STEP_UP_REQUIRED');
    expect((await as(cookie).get(`/api/admin/support/users/${member.id}/diagnostics`)).body.error.code).toBe('MFA_STEP_UP_REQUIRED');
    expect((await as(cookie).post('/api/account/mfa/verify', { code: '000000' })).status).toBe(400);
    // (20 minutes passed: the step used at sign-in is long gone; a code of that same step is still refused.)
    expect((await as(cookie).post('/api/account/mfa/verify', { code: codeFor(secret, 1) })).status).toBe(400);
    await ctx.rawDb.query(`UPDATE user_mfa SET last_step = last_step - 40`);
    expect((await as(cookie).post('/api/account/mfa/verify', { code: codeFor(secret, 0) })).status).toBe(200);
    const diag = await as(cookie).get(`/api/admin/support/users/${member.id}/diagnostics`);
    expect(diag.body?.error?.code ?? 'ok').toBe('ok');
    expect(diag.status).toBe(200);
    // A session from before MFA existed (mfa_at null) is refused outright.
    await ctx.rawDb.query('UPDATE sessions SET mfa_at = NULL WHERE token_hash IS NOT NULL');
    expect((await as(cookie).get('/api/admin/users')).body.error.code).toBe('MFA_REQUIRED');
  });

  it('production turns it on by default; it can be switched off explicitly', () => {
    const base = { NODE_ENV: 'production', APP_URL: 'https://mally.example.com', SECURITY_LOG_SECRET: 's'.repeat(40), MFA_ENCRYPTION_KEY: 'ab'.repeat(32) };
    expect(loadConfig(base).adminMfaRequired).toBe(true);
    expect(loadConfig({ ...base, ADMIN_MFA_REQUIRED: 'false' }).adminMfaRequired).toBe(false);
    expect(loadConfig({}).adminMfaRequired).toBe(false);
    expect(() => loadConfig({ ...base, MFA_ENCRYPTION_KEY: undefined })).toThrow(/MFA_ENCRYPTION_KEY is required/);
    expect(() => loadConfig({ ...base, MFA_ENCRYPTION_KEY: 'short' })).toThrow(/64 hex/);
  });
});
