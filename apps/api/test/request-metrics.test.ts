/**
 * The API's own request metrics (status page, phase 3): counted on every response by route TEMPLATE, method and
 * status with the time taken; server errors with a safe code; the API's health check apart; sampled into
 * monitoring_samples every few minutes and kept 30 days; the last hour on the status page and the history for
 * administrators only. Nothing personal or secret is ever kept: no address with ids, no query, no body, no
 * header, no cookie, no user, no amount, no error message.
 */
import { MONITORING_RETENTION_DAYS } from '@pfm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RequestMetrics, routeTemplate, safeErrorCode } from '../src/lib/request-metrics';
import { recordApplicationSample, recordDatabaseSample } from '../src/services/monitoring.service';
import { clearHistoryCache } from '../src/services/monitoring-history.service';
import { type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

describe('RequestMetrics (unit)', () => {
  it('keeps templates only; anything that is not a template is "unmatched"', () => {
    expect(routeTemplate('/api/wallets/:id')).toBe('/api/wallets/:id');
    expect(routeTemplate(undefined)).toBe('unmatched');
    expect(routeTemplate('/api/x?token=abc')).toBe('unmatched');
    expect(routeTemplate('/api/users/a b')).toBe('unmatched');
  });

  it('error codes: an UPPER_CASE code or a class name, never a message', () => {
    expect(safeErrorCode({ code: 'INVALID_STATE', message: 'secret 123' })).toBe('INVALID_STATE');
    expect(safeErrorCode(new TypeError('cannot read user@example.com'))).toBe('TypeError');
    expect(safeErrorCode({ code: 'lowercase message with spaces', name: '<script>' })).toBe('Error');
    expect(safeErrorCode(null)).toBe('Error');
  });

  it('counts by class, code, route and time; the health check apart; take() starts a new window', () => {
    let now = new Date('2026-11-21T12:00:00Z');
    const m = new RequestMetrics(() => now);
    m.record('GET', '/api/health', 200, 1);
    m.record('GET', '/api/wallets', 200, 12);
    m.record('GET', '/api/wallets', 200, 30);
    m.record('POST', '/api/expenses', 400, 5);
    m.record('POST', '/api/expenses', 500, 2500, 'TypeError');
    m.record('GET', '/api/reports/:id', 503, 9000);
    m.abort('/api/wallets');
    m.abort('/api/health');
    now = new Date('2026-11-21T12:05:00Z');
    const s = m.take();
    expect(s).toMatchObject({ total: 5, health: 1, byClass: { '2xx': 2, '3xx': 0, '4xx': 1, '5xx': 2 }, codes: { '200': 2, '400': 1, '500': 1, '503': 1 }, aborted: 1, timeouts: 1, exceptions: 1, maxMs: 9000 });
    expect(s.from).toBe('2026-11-21T12:00:00.000Z');
    expect(s.to).toBe('2026-11-21T12:05:00.000Z');
    expect(s.routes.find((r) => r.r === '/api/wallets')).toMatchObject({ m: 'GET', n: 2, e4: 0, e5: 0, sumMs: 42, maxMs: 30 });
    expect(s.errors.map((e) => [e.status, e.code])).toEqual([
      [500, 'TypeError'],
      [503, 'HTTP_503'],
    ]);
    const next = m.take();
    expect(next).toMatchObject({ total: 0, health: 0, routes: [], errors: [], from: '2026-11-21T12:05:00.000Z' });
  });

  it('memory is bounded: the busiest 40 routes and an "other" line; the last 20 server errors', () => {
    const m = new RequestMetrics();
    for (let i = 0; i < 60; i++) for (let k = 0; k <= i; k++) m.record('GET', `/api/r${i}`, 200, 1);
    for (let i = 0; i < 30; i++) m.record('GET', '/api/x', 500, 1, 'Error');
    const s = m.peek();
    expect(s.routes).toHaveLength(41);
    expect(s.routes.at(-1)).toMatchObject({ m: 'ALL', r: 'other' });
    expect(s.routes.reduce((t, r) => t + r.n, 0)).toBe(s.total);
    expect(s.errors).toHaveLength(20);
  });
});

let ctx: TestContext;
let member: TestUser;
const metrics = new RequestMetrics();
const SECRET = 'request-metrics-secret-value-7781';

beforeAll(async () => {
  ctx = await createTestContext({ requestMetrics: metrics });
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
  member = await ctx.registerUser('metrics.member@example.com', testPhone());
  metrics.take(); // start from the requests of this test only
});
afterAll(() => ctx.close());

describe('request metrics in the API', () => {
  it('every response is counted by route template; ids, queries, bodies, cookies and users are never kept', async () => {
    await ctx.request('GET', '/api/health');
    await ctx.request('GET', '/api/wallets', undefined, ctx.user.cookie);
    await ctx.request('GET', `/api/wallets/987654?token=${SECRET}`, undefined, ctx.user.cookie);
    await ctx.request('GET', `/api/does-not-exist/${SECRET}`);
    await ctx.request('POST', '/api/auth/login', { email: member.email, password: SECRET });
    await ctx.request('GET', '/api/admin/system', undefined, member.cookie);
    const s = metrics.peek();
    expect(s.health).toBe(1);
    expect(s.total).toBe(5);
    const routes = s.routes.map((r) => `${r.m} ${r.r}`);
    expect(routes).toEqual(expect.arrayContaining(['GET /api/wallets', 'GET /api/wallets/:id', 'GET unmatched', 'POST /api/auth/login', 'GET /api/admin/system']));
    expect(s.byClass['4xx']).toBeGreaterThanOrEqual(3); // 404s, the failed sign-in, the member's 403
    const raw = JSON.stringify(s);
    for (const bad of [SECRET, '987654', member.email, ctx.user.email, 'pfm_session']) expect(raw, bad).not.toContain(bad);
    expect(raw).not.toMatch(/"(user|userId|ip|email|message|body|headers?)"/);
  });

  it('samples are stored (kind application), counted in the last hour on the status page, and kept 30 days', async () => {
    expect(await recordApplicationSample(ctx.rawDb, metrics)).toBe(true);
    expect(metrics.peek().total).toBe(0);
    await ctx.request('GET', '/api/wallets', undefined, ctx.user.cookie); // in the current window
    const s = (await ctx.request('GET', '/api/admin/system', undefined, ctx.user.cookie)).body.data;
    const perf = s.health.parts.application.checks as { key: string; state: string; value: unknown; detail: Record<string, number> }[];
    const req = perf.find((c) => c.key === 'perf.requests')!;
    expect(req.state).toBe('healthy');
    expect(req.detail.requests).toBeGreaterThanOrEqual(6);
    expect(s.details.http.requests).toBe(req.detail.requests);
    expect(['healthy', 'warning', 'critical']).toContain(perf.find((c) => c.key === 'perf.p95')!.state);
    expect(s.health.parts.errors.checks.find((c: { key: string }) => c.key === 'err.rate5xx')).toMatchObject({ state: 'healthy', value: 0 });

    // A sample older than the retention is removed when the sampler next runs.
    await ctx.rawDb.query(`INSERT INTO monitoring_samples (kind, taken_at, data) VALUES ('application', now() - make_interval(days => $1), '{"total":1}')`, [MONITORING_RETENTION_DAYS + 1]);
    expect(await recordDatabaseSample(ctx.rawDb)).toBe(true);
    const { rows } = await ctx.rawDb.query<{ old: number }>(`SELECT count(*)::int AS old FROM monitoring_samples WHERE taken_at < now() - interval '30 days'`);
    expect(rows[0]!.old).toBe(0);
    const stored = JSON.stringify((await ctx.rawDb.query(`SELECT data FROM monitoring_samples WHERE kind = 'application'`)).rows);
    for (const bad of [SECRET, member.email, '987654', 'password', 'cookie']) expect(stored, bad).not.toContain(bad);
  });

  it('the history is for administrators only, validated, and summed into points, endpoints and recent errors', async () => {
    expect((await ctx.request('GET', '/api/admin/system/history')).status).toBe(401);
    expect((await ctx.request('GET', '/api/admin/system/history', undefined, member.cookie)).status).toBe(403);
    expect((await ctx.request('GET', '/api/admin/system/history?range=1y', undefined, ctx.user.cookie)).status).toBe(400);
    clearHistoryCache();
    const res = await ctx.request('GET', '/api/admin/system/history?range=24h', undefined, ctx.user.cookie);
    expect(res.status).toBe(200);
    const h = res.body.data;
    expect(h).toMatchObject({ range: '24h', bucketMinutes: 15, hostAvailable: false, host: [] });
    expect(h.application.length).toBeGreaterThanOrEqual(1);
    expect(h.application.reduce((t: number, p: { requests: number }) => t + p.requests, 0)).toBeGreaterThanOrEqual(5);
    expect(h.endpoints.map((e: { method: string; route: string }) => `${e.method} ${e.route}`)).toContain('GET /api/wallets');
    expect(h.database.length).toBeGreaterThanOrEqual(1);
    for (const r of ['7d', '30d']) expect((await ctx.request('GET', `/api/admin/system/history?range=${r}`, undefined, ctx.user.cookie)).status).toBe(200);
    expect(JSON.stringify(h)).not.toContain(SECRET);
  });
});
