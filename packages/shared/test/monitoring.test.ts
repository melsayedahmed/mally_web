/**
 * System monitoring rules: thresholds (defaults, bounds, direction), the four
 * states, freshness, and each part's health from recorded readings — a part
 * that could not be checked is unknown, never healthy.
 */
import { describe, expect, it } from 'vitest';
import {
  type ApplicationReadings,
  type DatabaseReadings,
  type MonitoringReadings,
  MONITORING_THRESHOLDS,
  NO_HOST_FILES,
  THRESHOLD_KEYS,
  combineStates,
  defaultThresholds,
  evaluateMonitoring,
  freshnessOf,
  mergeThresholds,
  monitoringThresholdsUpdateSchema,
  stateFor,
  thresholdProblem,
} from '../src';

const NOW = new Date('2026-11-21T12:00:00Z');
const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
const th = defaultThresholds();

const database = (over: Partial<DatabaseReadings> = {}): DatabaseReadings => ({
  checkedAt: at(0),
  reachable: true,
  latencyMs: 4,
  sizeBytes: 50_000_000,
  sizeBytesBefore: 49_000_000,
  sizeBeforeAt: at(86_400),
  connections: { total: 4, active: 1, idle: 3, idleInTransaction: 0, max: 50 },
  longQueries: 0,
  cacheHitPct: 99.9,
  deadlocks24h: 0,
  deadlocksSince: at(86_400),
  pool: { total: 2, idle: 2, waiting: 0, max: 10 },
  migrationsPending: [],
  ...over,
});
const application = (over: Partial<ApplicationReadings> = {}): ApplicationReadings => ({
  checkedAt: at(0),
  uptimeSeconds: 3600,
  startedAt: at(3600),
  daily: { scheduled: true, lastRunAt: at(3 * 3600), lastStatus: 'ok', stalled: false, lastSuccessAt: at(3 * 3600) },
  market: { failed24h: 0, runs24h: 70, lastRunAt: at(600) },
  email: { configured: true, dailyLimit: 0, failed7d: 0, pending: 0, production: true },
  sessions: { active: 25, online15m: 2, usersActive24h: 5, usersActive7d: 12 },
  http: {
    checkedAt: at(0), windowMinutes: 60, requests: 600, perMinute: 10, byClass: { '2xx': 560, '3xx': 0, '4xx': 40, '5xx': 0 }, codes: { '200': 560, '401': 40 },
    avgMs: 30, p50Ms: 20, p95Ms: 120, p99Ms: 300, p50Above: false, p95Above: false, p99Above: false, lowSample: false, maxMs: 450, eventLoop: { meanMs: 5, p99Ms: 20, maxMs: 40 }, pool: { size: 10, peakInUse: 2, peakWaiting: 0, meanWaiting: 0 }, rate4xxPct: 6.7, rate5xxPct: 0, aborted: 0, timeouts: 0, exceptions: 0, recentErrors: [],
  },
  jobs: null,
  ...over,
});
const readings = (over: Partial<MonitoringReadings> = {}): MonitoringReadings => ({
  database: database(),
  application: application(),
  security: { checkedAt: at(0), failedLogins24h: 3, rateLimited24h: 1, mcpAuthFailed24h: 0 },
  host: NO_HOST_FILES(NOW),
  deployments: { available: false, records: [] },
  ...over,
});
const checkOf = (r: ReturnType<typeof evaluateMonitoring>, part: keyof ReturnType<typeof evaluateMonitoring>['parts'], key: string) => r.parts[part].checks.find((c) => c.key === key)!;

describe('thresholds', () => {
  it('every default is valid, within its bounds and ordered in its bad direction', () => {
    for (const k of THRESHOLD_KEYS) expect(thresholdProblem(k, th[k]), k).toBeNull();
    expect(MONITORING_THRESHOLDS.dbCacheHitPct.direction).toBe('below');
    expect(th.dbCacheHitPct.critical).toBeLessThan(th.dbCacheHitPct.warning);
  });

  it('refuses out-of-range values and a critical level on the wrong side of the warning', () => {
    expect(thresholdProblem('diskPct', { warning: 80, critical: 120 })).toBe('out_of_range:1:100');
    expect(thresholdProblem('diskPct', { warning: 90, critical: 80 })).toBe('critical_below_warning');
    expect(thresholdProblem('certDays', { warning: 7, critical: 21 })).toBe('critical_above_warning');
    expect(monitoringThresholdsUpdateSchema.safeParse({ diskPct: { warning: 90, critical: 80 } }).success).toBe(false);
    expect(monitoringThresholdsUpdateSchema.safeParse({ unknownKey: { warning: 1, critical: 2 } }).success).toBe(false);
    expect(monitoringThresholdsUpdateSchema.safeParse({ diskPct: { warning: 70, critical: 85 } }).success).toBe(true);
  });

  it('stored settings override the defaults; invalid or unknown entries are ignored', () => {
    const m = mergeThresholds({ diskPct: { warning: 70, critical: 85 }, cpuPct: { warning: 99, critical: 10 }, nope: { warning: 1, critical: 2 } });
    expect(m.diskPct).toEqual({ warning: 70, critical: 85 });
    expect(m.cpuPct).toEqual(th.cpuPct);
    expect(Object.keys(m).sort()).toEqual([...THRESHOLD_KEYS].sort());
    expect(mergeThresholds(null)).toEqual(th);
  });

  it('a value against its pair, in both directions; no value is unknown, never healthy', () => {
    expect(stateFor('dbLatencyMs', 50, th)).toBe('healthy');
    expect(stateFor('dbLatencyMs', 200, th)).toBe('warning');
    expect(stateFor('dbLatencyMs', 1000, th)).toBe('critical');
    expect(stateFor('dbCacheHitPct', 99, th)).toBe('healthy');
    expect(stateFor('dbCacheHitPct', 93, th)).toBe('warning');
    expect(stateFor('dbCacheHitPct', 80, th)).toBe('critical');
    expect(stateFor('dbLatencyMs', null, th)).toBe('unknown');
    expect(stateFor('dbLatencyMs', Number.NaN, th)).toBe('unknown');
  });
});

describe('states and freshness', () => {
  it('the worst state wins, and an unchecked part is never healthy', () => {
    expect(combineStates(['healthy', 'healthy'])).toBe('healthy');
    expect(combineStates(['healthy', 'unknown'])).toBe('unknown');
    expect(combineStates(['unknown', 'warning'])).toBe('warning');
    expect(combineStates(['warning', 'critical', 'unknown'])).toBe('critical');
    expect(combineStates([])).toBe('unknown');
  });

  it('fresh / stale / missing', () => {
    expect(freshnessOf(at(30), 120, NOW)).toBe('fresh');
    expect(freshnessOf(at(600), 120, NOW)).toBe('stale');
    expect(freshnessOf(null, 120, NOW)).toBe('missing');
    expect(freshnessOf('not a date', 120, NOW)).toBe('missing');
  });
});

describe('each part from its readings', () => {
  it('all good: database and application healthy; without the host folder the server, backups and host security checks are unknown', () => {
    const r = evaluateMonitoring(readings(), th, NOW);
    // The database's own live checks pass; its superuser view comes from the host monitor, unknown without its folder.
    for (const c of r.parts.database.checks) {
      if (['db.sessions', 'db.waitingLocks', 'db.oldestXact'].includes(c.key)) expect(c).toMatchObject({ state: 'unknown', reason: 'collector_unavailable' });
      else expect(c.state, c.key).toBe('healthy');
    }
    expect(r.parts.database.state).toBe('unknown');
    expect(r.parts.application.state).toBe('healthy');
    expect(checkOf(r, 'security', 'sec.failedLogins').state).toBe('healthy');
    for (const part of ['server', 'backup'] as const) {
      expect(r.parts[part].state).toBe('unknown');
      for (const c of r.parts[part].checks) expect(c).toMatchObject({ state: 'unknown', reason: 'collector_unavailable', freshness: 'missing' });
    }
    expect(checkOf(r, 'security', 'sec.cert')).toMatchObject({ state: 'unknown', reason: 'collector_unavailable' });
    expect(r.parts.security.state).toBe('unknown');
    expect(r.overall).toBe('unknown');
    // Every check says when it was read and how fresh that is.
    for (const p of Object.values(r.parts)) for (const c of p.checks) expect(['fresh', 'stale', 'missing']).toContain(c.freshness);
  });

  it('database: thresholds decide, pending migrations are critical, a stale reading is unknown', () => {
    const r = evaluateMonitoring(readings({ database: database({ latencyMs: 450, connections: { total: 46, active: 40, idle: 6, idleInTransaction: 0, max: 50 }, migrationsPending: ['0107_x'] }) }), th, NOW);
    expect(checkOf(r, 'database', 'db.latency').state).toBe('warning');
    expect(checkOf(r, 'database', 'db.connections')).toMatchObject({ state: 'critical', value: 92 });
    expect(checkOf(r, 'database', 'db.migrations')).toMatchObject({ state: 'critical', reason: 'pending', detail: { ids: '0107_x' } });
    expect(r.parts.database.state).toBe('critical');

    const old = evaluateMonitoring(readings({ database: database({ checkedAt: at(3600) }) }), th, NOW);
    expect(checkOf(old, 'database', 'db.latency')).toMatchObject({ state: 'unknown', reason: 'stale', freshness: 'stale' });
  });

  it('database down: critical, and its other readings unknown (not zero)', () => {
    const r = evaluateMonitoring(readings({ database: database({ reachable: false, latencyMs: null, connections: null, longQueries: null, cacheHitPct: null, deadlocks24h: null, sizeBytes: null }) }), th, NOW);
    expect(checkOf(r, 'database', 'db.reachable')).toMatchObject({ state: 'critical', reason: 'unreachable' });
    for (const k of ['db.latency', 'db.connections', 'db.longQueries', 'db.cacheHit', 'db.size']) expect(checkOf(r, 'database', k).state, k).toBe('unknown');
    expect(r.overall).toBe('critical');
  });

  it('deadlocks need a day of history: unknown until then, then the delta against the threshold', () => {
    const none = evaluateMonitoring(readings({ database: database({ deadlocks24h: null, deadlocksSince: null }) }), th, NOW);
    expect(checkOf(none, 'database', 'db.deadlocks')).toMatchObject({ state: 'unknown', reason: 'no_history_yet', freshness: 'missing' });
    const some = evaluateMonitoring(readings({ database: database({ deadlocks24h: 5 }) }), th, NOW);
    expect(checkOf(some, 'database', 'db.deadlocks')).toMatchObject({ state: 'warning', value: 5 });
  });

  it('the embedded database has no pool: unknown with its reason', () => {
    const r = evaluateMonitoring(readings({ database: database({ pool: null }) }), th, NOW);
    expect(checkOf(r, 'database', 'db.pool')).toMatchObject({ state: 'unknown', reason: 'not_applicable' });
    const waiting = evaluateMonitoring(readings({ database: database({ pool: { total: 10, idle: 0, waiting: 3, max: 10 } }) }), th, NOW);
    expect(checkOf(waiting, 'database', 'db.pool')).toMatchObject({ state: 'warning', reason: 'waiting' });
  });

  it('daily job: failed or stalled is critical, partial or overdue a warning, not scheduled a warning', () => {
    const daily = (d: Partial<ApplicationReadings['daily']>) => checkOf(evaluateMonitoring(readings({ application: application({ daily: { ...application().daily, ...d } }) }), th, NOW), 'jobs', 'app.dailyJob');
    expect(daily({ lastStatus: 'failed' })).toMatchObject({ state: 'critical', reason: 'failed' });
    expect(daily({ lastStatus: 'running', stalled: true })).toMatchObject({ state: 'critical', reason: 'stalled' });
    expect(daily({ lastStatus: 'partial' })).toMatchObject({ state: 'warning', reason: 'partial' });
    expect(daily({ lastRunAt: at(30 * 3600) })).toMatchObject({ state: 'warning', reason: 'overdue', value: 30 });
    expect(daily({ lastRunAt: at(60 * 3600) })).toMatchObject({ state: 'critical', reason: 'overdue' });
    expect(daily({ scheduled: false })).toMatchObject({ state: 'warning', reason: 'not_scheduled' });
    expect(daily({ lastRunAt: null, lastStatus: null })).toMatchObject({ state: 'warning', reason: 'never_ran' });
  });

  it('email paused by its daily limit is said as such, not a fault; failures and a missing provider are warnings', () => {
    const email = (e: Partial<ApplicationReadings['email']>) => checkOf(evaluateMonitoring(readings({ application: application({ email: { ...application().email, ...e } }) }), th, NOW), 'jobs', 'app.email');
    expect(email({})).toMatchObject({ state: 'healthy', reason: 'paused' });
    expect(email({ failed7d: 2 })).toMatchObject({ state: 'warning', reason: 'failed' });
    expect(email({ configured: false })).toMatchObject({ state: 'warning', reason: 'not_configured' });
    expect(email({ configured: false, production: false })).toMatchObject({ state: 'healthy' });
  });

  it('records that could not be read are unknown, never zero', () => {
    const r = evaluateMonitoring(readings({ application: application({ market: null, sessions: null }), security: null }), th, NOW);
    expect(checkOf(r, 'jobs', 'app.market')).toMatchObject({ state: 'unknown', value: null, reason: 'not_available' });
    expect(checkOf(r, 'application', 'app.sessions')).toMatchObject({ state: 'unknown', value: null });
    expect(checkOf(r, 'security', 'sec.failedLogins')).toMatchObject({ state: 'unknown', value: null });
  });

  it('failed sign-ins against the threshold', () => {
    const r = evaluateMonitoring(readings({ security: { checkedAt: at(0), failedLogins24h: 250, rateLimited24h: 30, mcpAuthFailed24h: 4 } }), th, NOW);
    expect(checkOf(r, 'security', 'sec.failedLogins')).toMatchObject({ state: 'critical', value: 250, detail: { rateLimited: 30, mcpAuthFailed: 4 } });
  });
});
