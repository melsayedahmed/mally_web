/**
 * SEC-18: parallel attempts can't slip past a limit. Each sign-in takes its slot (atomically,
 * under an advisory lock) before the password is checked; a successful one gives it back.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { TEST_PASSWORD, type TestContext, createTestContext } from './helpers';

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

describe('rate limits under concurrency', () => {
  it('25 parallel wrong passwords: at most the limit (10) are checked, the rest get 429', async () => {
    ctx = await createTestContext();
    const attempts = await Promise.all(
      Array.from({ length: 25 }, () => ctx!.request('POST', '/api/auth/login', { email: ctx!.user.email, password: 'wrong-password-1' })),
    );
    const checked = attempts.filter((r) => r.status === 401).length;
    const limited = attempts.filter((r) => r.status === 429).length;
    expect(checked).toBe(10);
    expect(limited).toBe(15);
  });

  it('successful sign-ins do not use up the limit', async () => {
    ctx = await createTestContext();
    for (let i = 0; i < 15; i++) {
      expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD })).status).toBe(200);
    }
  });

  it('a refused attempt (already over the limit) is not counted again', async () => {
    ctx = await createTestContext({ rateLimits: { ...DEFAULT_RATE_LIMITS, login: { max: 2, windowSec: 900 } } });
    for (let i = 0; i < 2; i++) expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: 'wrong-password-1' })).status).toBe(401);
    for (let i = 0; i < 3; i++) expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD })).status).toBe(429);
    const { rows } = await ctx.rawDb.query<{ n: number }>("SELECT count(*)::int AS n FROM login_attempts WHERE kind = 'login'");
    expect(rows[0]!.n).toBe(2);
  });
});

describe('password hashing parameters (SEC-14)', () => {
  it('new passwords use scrypt N=2^15, r=8, p=3; an older p=1 hash is upgraded at the next sign-in', async () => {
    const { scrypt, randomBytes } = await import('node:crypto');
    ctx = await createTestContext();
    const stored = async () => (await ctx!.rawDb.query<{ h: string }>('SELECT password_hash AS h FROM users WHERE id = $1', [ctx!.user.id])).rows[0]!.h;
    expect((await stored()).split('$').slice(0, 4)).toEqual(['scrypt', '32768', '8', '3']);
    // A hash as the previous version stored it (p=1).
    const salt = randomBytes(16);
    const key = await new Promise<Buffer>((res, rej) => scrypt(TEST_PASSWORD.normalize('NFKC'), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));
    await ctx.rawDb.query('UPDATE users SET password_hash = $1 WHERE id = $2', [['scrypt', 32768, 8, 1, salt.toString('base64url'), key.toString('base64url')].join('$'), ctx.user.id]);
    expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD })).status).toBe(200);
    expect((await stored()).split('$').slice(0, 4)).toEqual(['scrypt', '32768', '8', '3']);
    expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: TEST_PASSWORD })).status).toBe(200);
    expect((await ctx.request('POST', '/api/auth/login', { email: ctx.user.email, password: 'wrong-password-1' })).status).toBe(401);
  });
});
