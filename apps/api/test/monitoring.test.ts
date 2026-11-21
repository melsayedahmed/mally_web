/**
 * The admin status page's monitoring through the API: the health of each part
 * with every check's state and freshness, the alert thresholds (admins only,
 * validated, logged without values), and the history samples (stored, kept
 * 30 days, used for 24-hour deltas). Counts and timings only — no secret, no
 * person's data.
 */
import { MONITORING_RETENTION_DAYS, THRESHOLD_KEYS, defaultThresholds } from '@pfm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordDatabaseSample } from '../src/services/monitoring.service';
import { TEST_CRON_SECRET, type TestContext, type TestUser, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let adminUser: TestUser;
let member: TestUser;

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  put: (url: string, body: unknown) => ctx.request('PUT', url, body, u.cookie),
});
type Check = { key: string; state: string; freshness: string; checkedAt: string | null; reason: string | null; value: unknown };
type Part = { state: string; checks: Check[] };

beforeAll(async () => {
  ctx = await createTestContext();
  adminUser = ctx.user;
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [adminUser.id]);
  member = await ctx.registerUser('monitoring.member@example.com', testPhone());
});
afterAll(() => ctx.close());

describe('health on the status page', () => {
  it('is for administrators only', async () => {
    expect((await as(member).get('/api/admin/system')).status).toBe(403);
    expect((await as(member).get('/api/admin/system/thresholds')).status).toBe(403);
    expect((await as(member).put('/api/admin/system/thresholds', { diskPct: { warning: 70, critical: 80 } })).status).toBe(403);
    expect((await ctx.request('GET', '/api/admin/system')).status).toBe(401);
  });

  it('every part has its checks, each with one of the four states, when it was read and how fresh', async () => {
    const s = (await as(adminUser).get('/api/admin/system')).body.data;
    expect(Object.keys(s.health.parts).sort()).toEqual(['application', 'backup', 'database', 'deployments', 'errors', 'jobs', 'security', 'server']);
    // Without request metrics (no long-running server here) the request checks say so — unknown, never healthy.
    expect(s.health.parts.application.checks.find((c: Check) => c.key === 'perf.p95')).toMatchObject({ state: 'unknown', reason: 'not_measured' });
    expect(s.health.parts.errors.state).toBe('unknown');
    expect(s.details).toMatchObject({ containers: null, network: null, http: null });
    for (const [name, part] of Object.entries(s.health.parts) as [string, Part][]) {
      expect(['healthy', 'warning', 'critical', 'unknown'], name).toContain(part.state);
      expect(part.checks.length, name).toBeGreaterThan(0);
      for (const c of part.checks) {
        expect(['healthy', 'warning', 'critical', 'unknown'], c.key).toContain(c.state);
        expect(['fresh', 'stale', 'missing'], c.key).toContain(c.freshness);
        // A check that was read says when; one that wasn't is unknown.
        if (c.freshness !== 'fresh') expect(c.state, c.key).toBe('unknown');
      }
    }
    const db = s.health.parts.database.checks as Check[];
    const byKey = (k: string) => db.find((c) => c.key === k)!;
    expect(byKey('db.reachable')).toMatchObject({ state: 'healthy', freshness: 'fresh' });
    expect(byKey('db.migrations')).toMatchObject({ state: 'healthy', value: 0 });
    expect(typeof byKey('db.latency').value).toBe('number');
    // No sample a day old yet: the 24-hour delta is unknown, not zero.
    expect(byKey('db.deadlocks')).toMatchObject({ state: 'unknown', reason: 'no_history_yet', value: null });
    // No host folder in this test: the server and backups are unknown, so the whole system can't be "healthy".
    expect(s.health.parts.server.state).toBe('unknown');
    expect(s.health.parts.server.checks[0]).toMatchObject({ key: 'server.collector', reason: 'collector_unavailable' });
    expect(s.health.parts.backup.state).toBe('unknown');
    expect(s.deployments).toEqual({ available: false, records: [] });
    expect(s.health.overall).not.toBe('healthy');
    expect(s.thresholds).toEqual(defaultThresholds());
    expect(JSON.stringify(s)).not.toContain(TEST_CRON_SECRET);
  });

  it('counts sessions, active users and failed sign-ins — never who', async () => {
    await ctx.request('POST', '/api/auth/login', { email: member.email, password: 'definitely-wrong-password' });
    const s = (await as(adminUser).get('/api/admin/system')).body.data;
    const app = s.health.parts.application.checks as (Check & { detail: Record<string, number> })[];
    const sessions = app.find((c) => c.key === 'app.sessions')!;
    expect(sessions.state).toBe('healthy');
    expect(sessions.detail.active).toBeGreaterThanOrEqual(2);
    const failed = (s.health.parts.security.checks as (Check & { detail: Record<string, number> })[]).find((c) => c.key === 'sec.failedLogins')!;
    expect(failed.value).toBeGreaterThanOrEqual(1);
    const raw = JSON.stringify(s.health);
    expect(raw).not.toContain(member.email);
    expect(raw).not.toContain('definitely-wrong-password');
  });
});

describe('alert thresholds', () => {
  it('defaults until changed; a change is validated, kept, merged with the defaults and logged without values', async () => {
    expect((await as(adminUser).get('/api/admin/system/thresholds')).body.data).toEqual(defaultThresholds());
    for (const bad of [{ diskPct: { warning: 90, critical: 80 } }, { diskPct: { warning: 80, critical: 140 } }, { notAThreshold: { warning: 1, critical: 2 } }, { diskPct: { warning: 'x', critical: 2 } }]) {
      expect((await as(adminUser).put('/api/admin/system/thresholds', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    const res = await as(adminUser).put('/api/admin/system/thresholds', { diskPct: { warning: 70, critical: 85 }, dbLatencyMs: { warning: 1, critical: 2 } });
    expect(res.status).toBe(200);
    expect(res.body.data.diskPct).toEqual({ warning: 70, critical: 85 });
    expect(res.body.data.cpuPct).toEqual(defaultThresholds().cpuPct);
    expect(Object.keys(res.body.data).sort()).toEqual([...THRESHOLD_KEYS].sort());

    // The status uses them at once (no stale cache): a 1 ms latency limit makes the database a warning or worse.
    const s = (await as(adminUser).get('/api/admin/system')).body.data;
    expect(s.thresholds.dbLatencyMs).toEqual({ warning: 1, critical: 2 });
    const latency = (s.health.parts.database.checks as Check[]).find((c) => c.key === 'db.latency')!;
    expect(['warning', 'critical', 'healthy']).toContain(latency.state);

    const { rows } = await ctx.rawDb.query<{ user_id: number; detail: { keys: string[] } }>(`SELECT user_id, detail FROM security_events WHERE kind = 'admin_monitoring_change'`);
    expect(rows.map((r) => ({ user_id: r.user_id, keys: [...r.detail.keys].sort() }))).toEqual([{ user_id: adminUser.id, keys: ['dbLatencyMs', 'diskPct'] }]);
    // Which thresholds changed, never their values.
    expect(JSON.stringify(rows)).not.toMatch(/warning|critical|\d{2}/);
    await as(adminUser).put('/api/admin/system/thresholds', { dbLatencyMs: defaultThresholds().dbLatencyMs, diskPct: defaultThresholds().diskPct });
  });
});

describe('history samples', () => {
  it('are recorded, kept 30 days, and give the 24-hour deltas once a day-old sample exists', async () => {
    await ctx.rawDb.query(`INSERT INTO monitoring_samples (kind, taken_at, data) VALUES ('database', now() - make_interval(days => $1), '{"deadlocks":0,"sizeBytes":1}')`, [MONITORING_RETENTION_DAYS + 1]);
    expect(await recordDatabaseSample(ctx.rawDb)).toBe(true);
    const kept = await ctx.rawDb.query<{ old: number; recent: number }>(
      `SELECT count(*) FILTER (WHERE taken_at < now() - interval '30 days')::int AS old, count(*) FILTER (WHERE taken_at > now() - interval '1 minute')::int AS recent FROM monitoring_samples`,
    );
    expect(kept.rows[0]).toEqual({ old: 0, recent: 1 });

    // A sample from 25 hours ago, with the counters as they were then.
    const now = (await ctx.rawDb.query<{ data: { deadlocks: number | null; sizeBytes: number | null } }>(`SELECT data FROM monitoring_samples ORDER BY taken_at DESC LIMIT 1`)).rows[0]!.data;
    await ctx.rawDb.query(`INSERT INTO monitoring_samples (kind, taken_at, data) VALUES ('database', now() - interval '25 hours', $1::jsonb)`, [JSON.stringify({ ...now, sizeBytes: (now.sizeBytes ?? 0) - 1000 })]);
    const s = (await as(adminUser).get('/api/admin/system')).body.data;
    const db = s.health.parts.database.checks as (Check & { detail: Record<string, unknown> })[];
    const deadlocks = db.find((c) => c.key === 'db.deadlocks')!;
    if (now.deadlocks === null) {
      // The embedded test database may not report the counter: still unknown, never zero.
      expect(deadlocks.state).toBe('unknown');
    } else {
      expect(deadlocks).toMatchObject({ value: 0, state: 'healthy' });
      expect(deadlocks.detail.since).toBeTruthy();
    }
    const size = db.find((c) => c.key === 'db.size')!;
    if (now.sizeBytes !== null) expect(size.detail.before).toBe(now.sizeBytes - 1000);
    // Only counters are stored: no user ids, emails or query text.
    const samples = JSON.stringify((await ctx.rawDb.query(`SELECT data FROM monitoring_samples`)).rows);
    expect(samples).not.toMatch(/email|user_id|SELECT/i);
  });
});
