import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { type AuthConfig, ConfigError, loadConfig } from '../src/config';
import type { Database } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { SESSION_TTL_SECONDS, createSessionToken, isValidSessionToken, readCookie } from '../src/lib/auth';
import { MAX_FAILED_LOGINS } from '../src/routes/auth.routes';
import { openTestDatabase } from './helpers';

const auth: AuthConfig = { password: 'correct horse battery', secret: 'x'.repeat(40), secureCookies: true };

describe('password protection', () => {
  let db: Database;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = await openTestDatabase();
    await runMigrations(db);
    app = await buildApp({ db, auth, authOptions: { failureDelayMs: 0 }, allowedHosts: ['*'] });
  });
  afterAll(async () => {
    await app.close();
    await db.close();
  });

  const login = (password: string, ip = '10.0.0.1') =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { password }, remoteAddress: ip });
  const sessionCookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie']).split(';')[0]!;

  it('refuses financial data without a session, but keeps health and session status public', async () => {
    for (const url of ['/api/config', '/api/wallets', '/api/reports/monthly?year=2026&month=10']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHORIZED');
    }
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    const status = await app.inject({ method: 'GET', url: '/api/auth/session' });
    expect(status.json().data).toEqual({ required: true, authenticated: false });
  });

  it('rejects a wrong password and sets no cookie', async () => {
    const res = await login('wrong password', '10.0.0.2');
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_PASSWORD');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('signs in with the right password: HttpOnly, Secure, SameSite=Strict cookie that unlocks the API', async () => {
    const res = await login(auth.password);
    expect(res.statusCode).toBe(200);
    const header = String(res.headers['set-cookie']);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/SameSite=Strict/);
    expect(header).toMatch(new RegExp(`Max-Age=${SESSION_TTL_SECONDS}`));

    const cookie = sessionCookieOf(res);
    const config = await app.inject({ method: 'GET', url: '/api/config', headers: { cookie } });
    expect(config.statusCode).toBe(200);
    expect(config.json().data.timezone).toBe('Africa/Cairo');
    const status = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } });
    expect(status.json().data).toEqual({ required: true, authenticated: true });
  });

  it('rejects tampered, expired and foreign-secret tokens', async () => {
    const good = createSessionToken(auth.secret, auth.password);
    expect(isValidSessionToken(good, auth.secret, auth.password)).toBe(true);
    expect(isValidSessionToken(good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A'), auth.secret, auth.password)).toBe(false);
    expect(isValidSessionToken(good, 'y'.repeat(40), auth.password)).toBe(false);
    // Changing the password signs every session out.
    expect(isValidSessionToken(good, auth.secret, 'a different password')).toBe(false);
    const expired = createSessionToken(auth.secret, auth.password, Date.now() - (SESSION_TTL_SECONDS + 1) * 1000);
    expect(isValidSessionToken(expired, auth.secret, auth.password)).toBe(false);
    expect(isValidSessionToken(undefined, auth.secret, auth.password)).toBe(false);

    const res = await app.inject({ method: 'GET', url: '/api/config', headers: { cookie: `pfm_session=${expired}` } });
    expect(res.statusCode).toBe(401);
  });

  it('signs out by clearing the cookie', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout', payload: {} });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/pfm_session=;.*Max-Age=0/);
  });

  it('throttles password guessing per client address (stored in the database, shared by all instances)', async () => {
    const ip = '10.0.0.99';
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) expect((await login(`guess ${i}`, ip)).statusCode).toBe(401);
    const blocked = await login(auth.password, ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('TOO_MANY_ATTEMPTS');
    // Other addresses are unaffected.
    expect((await login(auth.password, '10.0.0.100')).statusCode).toBe(200);
  });

  it('reads one cookie from a Cookie header', () => {
    expect(readCookie('a=1; pfm_session=v1.2.x; b=3', 'pfm_session')).toBe('v1.2.x');
    expect(readCookie(undefined, 'pfm_session')).toBeUndefined();
  });
});

describe('open local API (no password configured)', () => {
  it('reports that no sign-in is needed', async () => {
    const db = await openTestDatabase();
    await runMigrations(db);
    const app = await buildApp({ db });
    const res = await app.inject({ method: 'GET', url: '/api/auth/session' });
    expect(res.json().data).toEqual({ required: false, authenticated: true });
    expect((await app.inject({ method: 'GET', url: '/api/config' })).statusCode).toBe(200);
    await app.close();
    await db.close();
  });
});

describe('deployment configuration', () => {
  const vercel = { VERCEL: '1', DATABASE_URL: 'postgres://u:p@db.example/app', APP_PASSWORD: auth.password, SESSION_SECRET: auth.secret };

  it('accepts a complete Vercel configuration: Postgres, password, same-origin, any host', () => {
    const config = loadConfig(vercel);
    expect(config.databaseUrl).toBe(vercel.DATABASE_URL);
    expect(config.auth).toEqual({ password: auth.password, secret: auth.secret, secureCookies: true });
    expect(config.corsOrigin).toBe(false);
    expect(config.allowedHosts).toEqual(['*']);
    expect(config.timezone).toBe('Africa/Cairo');
  });

  it('falls back to POSTGRES_URL from Vercel storage integrations', () => {
    const { DATABASE_URL: _omit, ...rest } = vercel;
    expect(loadConfig({ ...rest, POSTGRES_URL: 'postgres://x/y' }).databaseUrl).toBe('postgres://x/y');
  });

  it('refuses to start on Vercel without a database, a password or a strong session secret — naming each problem, never a value', () => {
    let error: unknown;
    try {
      loadConfig({ VERCEL: '1', APP_PASSWORD: 'short', SESSION_SECRET: 'tiny' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const message = (error as ConfigError).message;
    expect(message).toMatch(/DATABASE_URL/);
    expect(message).toMatch(/APP_PASSWORD must be at least/);
    expect(message).toMatch(/SESSION_SECRET/);
    expect(message).not.toMatch(/short|tiny/);
    expect(() => loadConfig({ VERCEL: '1', DATABASE_URL: 'postgres://x/y' })).toThrow(/APP_PASSWORD is required/);
  });

  it('keeps local development unchanged: PGlite, no password, local hosts only', () => {
    const config = loadConfig({});
    expect(config.databaseUrl).toBeUndefined();
    expect(config.auth).toBeNull();
    expect(config.allowedHosts).toEqual(['localhost', '127.0.0.1', '::1']);
    expect(config.corsOrigin).toBe('http://localhost:5173');
  });
});
