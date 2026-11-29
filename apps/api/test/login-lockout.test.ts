/**
 * Targeted account lockout (security audit 2026-11-29, M6). Someone who knows a member's email must not be able
 * to keep that member out by sending wrong passwords — while brute force and credential stuffing stay limited.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { TEST_PASSWORD, type TestContext, type TestContextOptions, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
const open = async (options: TestContextOptions = {}) => (ctx = await createTestContext(options));
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

const cookies = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : raw ? [String(raw)] : []) as string[];
};
const deviceCookieOf = (res: { headers: Record<string, unknown> }) => cookies(res).find((c) => c.startsWith('pfm_device='))?.split(';')[0];
const login = (email: string, password: string, ip: string, device?: string) =>
  ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, remoteAddress: ip, ...(device ? { headers: { cookie: device } } : {}) });

/** Signs the member in once from their own phone (address 10.50.0.1) and returns that phone's device cookie. */
async function memberPhone(): Promise<string> {
  const res = await login(ctx.user.email, TEST_PASSWORD, '10.50.0.1');
  expect(res.statusCode).toBe(200);
  const device = deviceCookieOf(res);
  expect(device).toMatch(/^pfm_device=[A-Za-z0-9_-]{43}$/);
  return device!;
}
/** An attacker fills the per-email limit from many addresses. */
async function attack(email: string, times: number, from = (i: number) => `10.66.${Math.floor(i / 250)}.${(i % 250) + 1}`) {
  for (let i = 0; i < times; i++) expect((await login(email, `wrong-guess-${i}`, from(i))).statusCode).toBe(401);
}

describe('targeted lockout', () => {
  it("strangers' failures cannot lock the member's own device out", async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, loginEmail: { max: 5, windowSec: 900 } } });
    const phone = await memberPhone();
    await attack(ctx.user.email, 5);
    // A new, unknown device is throttled (the attacker's next guess too) …
    const unknown = await login(ctx.user.email, TEST_PASSWORD, '10.77.0.1');
    expect(unknown.statusCode).toBe(429);
    expect(unknown.json().error.code).toBe('TOO_MANY_ATTEMPTS');
    expect((await login(ctx.user.email, 'wrong-guess-x', '10.77.0.2')).statusCode).toBe(429);
    // … but the member's phone signs in, from any address.
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.50.0.1', phone)).statusCode).toBe(200);
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.99.0.9', phone)).statusCode).toBe(200);
    // The member is told (once a day), in the security notices.
    const { rows } = await ctx.rawDb.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'login_throttled'`, [ctx.user.id]);
    expect(rows[0]!.n).toBe(1);
  });

  it('a neighbour on the same address (NAT) who fills the address limit does not block a known device', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, login: { max: 3, windowSec: 900 } } });
    const phone = await memberPhone();
    const other = await ctx.registerUser('neighbour-target@example.com', testPhone());
    for (let i = 0; i < 3; i++) await login(other.email, `guess-${i}`, '10.50.0.1');
    expect((await login('someone@example.com', 'whatever-1', '10.50.0.1')).statusCode).toBe(429);
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.50.0.1', phone)).statusCode).toBe(200);
  });

  it('a stolen or forged device cookie does not open the way for guessing: the email+address limit still holds', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, loginPair: { max: 3, windowSec: 900 } } });
    const phone = await memberPhone();
    for (let i = 0; i < 3; i++) expect((await login(ctx.user.email, `guess-${i}`, '10.88.0.1', phone)).statusCode).toBe(401);
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.88.0.1', phone)).statusCode).toBe(429);
    // Another address of the same device is a different pair.
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.88.0.2', phone)).statusCode).toBe(200);
  });

  it("a device cookie only counts for its own account; a made-up one counts for none", async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, loginEmail: { max: 3, windowSec: 900 } } });
    const victim = await ctx.registerUser('victim@example.com', testPhone());
    // The attacker's own account and device …
    const mine = deviceCookieOf(await login(ctx.user.email, TEST_PASSWORD, '10.66.9.1'))!;
    await attack(victim.email, 3);
    // … do not get past the victim's per-email limit, and neither does a forged token.
    expect((await login(victim.email, TEST_PASSWORD, '10.66.9.1', mine)).statusCode).toBe(429);
    expect((await login(victim.email, TEST_PASSWORD, '10.66.9.2', `pfm_device=${'A'.repeat(43)}`)).statusCode).toBe(429);
  });

  it('a password reset clears the throttle (the owner proved the mailbox) and forgets every remembered device', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, loginEmail: { max: 3, windowSec: 900 } } });
    const phone = await memberPhone();
    await attack(ctx.user.email, 3);
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.77.0.1')).statusCode).toBe(429);
    await ctx.app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: ctx.user.email }, remoteAddress: '10.77.0.1' });
    const token = ctx.mail.at(-1)!.link.split('#token=')[1]!;
    const reset = await ctx.app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, password: 'brand-new-pass-1', confirmPassword: 'brand-new-pass-1' }, remoteAddress: '10.77.0.1' });
    expect(reset.statusCode).toBe(200);
    expect((await login(ctx.user.email, 'brand-new-pass-1', '10.77.0.1')).statusCode).toBe(200);
    const { rows } = await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM login_known_devices WHERE user_id = $1', [ctx.user.id]);
    expect(rows[0]!.n).toBe(1); // only the device that just signed in; the old phone was forgotten
    expect(phone).toBeDefined();
  });

  it('brute force is still limited: per address, per email+address, and per email for unknown devices', async () => {
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, loginPair: { max: 4, windowSec: 900 }, loginEmail: { max: 6, windowSec: 900 } } });
    for (let i = 0; i < 4; i++) expect((await login(ctx.user.email, `g-${i}`, '10.12.0.1')).statusCode).toBe(401);
    expect((await login(ctx.user.email, `g-x`, '10.12.0.1')).statusCode).toBe(429);
    await attack(ctx.user.email, 2, (i) => `10.13.0.${i + 1}`);
    expect((await login(ctx.user.email, TEST_PASSWORD, '10.14.0.1')).statusCode).toBe(429);
  });

  it('the device cookie: HttpOnly, SameSite=Strict, sent only to /api/auth; stored hashed; none on a failed sign-in', async () => {
    await open();
    const ok = await login(ctx.user.email, TEST_PASSWORD, '10.20.0.1');
    const c = cookies(ok).find((x) => x.startsWith('pfm_device='))!;
    expect(c).toMatch(/; Path=\/api\/auth; HttpOnly; SameSite=Strict; Max-Age=\d+/);
    expect(cookies(ok)[0]).toMatch(/^pfm_session=/);
    const token = c.split(';')[0]!.split('=')[1]!;
    const { rows } = await ctx.rawDb.query<{ token_hash: string }>('SELECT token_hash FROM login_known_devices WHERE user_id = $1', [ctx.user.id]);
    expect(rows.map((r) => r.token_hash)).not.toContain(token);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash))).toBe(true);
    expect((await login(ctx.user.email, 'wrong-password-1', '10.20.0.1')).headers['set-cookie']).toBeUndefined();
    // The same device signing in again keeps its token (no pile-up).
    const again = await login(ctx.user.email, TEST_PASSWORD, '10.20.0.1', c.split(';')[0]);
    expect(deviceCookieOf(again)).toBe(c.split(';')[0]);
  });
});
