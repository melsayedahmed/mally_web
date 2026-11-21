/**
 * The health of each part of the system from the readings the API gathers
 * (database, application records, the security log) and, once installed,
 * the host collector's file. Pure: the same readings and thresholds always
 * give the same states, so it is tested without a server.
 */
import {
  type HealthState,
  type MonitoringCheck,
  type MonitoringPart,
  type MonitoringPartKey,
  type MonitoringThresholds,
  MONITORING_PARTS,
  combineStates,
  monitoringCheck,
  monitoringPart,
  stateFor,
} from './monitoring';

/** How old a reading may be before it says nothing about now (seconds). */
export const MONITORING_MAX_AGE = {
  /** Asked of the database / API on this request (the status is cached briefly). */
  live: 120,
  /** History samples, taken every MONITORING_SAMPLE_MINUTES (three missed samples = stale). */
  samples: 3 * 5 * 60,
} as const;
/** The API stores a database (and application) sample this often, and keeps MONITORING_RETENTION_DAYS of them. */
export const MONITORING_SAMPLE_MINUTES = 5;
export const MONITORING_RETENTION_DAYS = 30;
/** A query still running after this long counts as long-running. */
export const LONG_QUERY_SECONDS = 30;

export interface DatabaseReadings {
  checkedAt: string;
  reachable: boolean;
  latencyMs: number | null;
  sizeBytes: number | null;
  /** Size in the newest sample at least 24 hours old (growth), with its time. */
  sizeBytesBefore: number | null;
  sizeBeforeAt: string | null;
  connections: { total: number; active: number; idle: number; idleInTransaction: number; max: number } | null;
  longQueries: number | null;
  cacheHitPct: number | null;
  /** Deadlocks since the sample ~24 hours ago (null until such a sample exists). */
  deadlocks24h: number | null;
  deadlocksSince: string | null;
  /** The API's own connection pool (null where the database is embedded). */
  pool: { total: number; idle: number; waiting: number; max: number } | null;
  migrationsPending: string[];
}

export interface ApplicationReadings {
  checkedAt: string;
  uptimeSeconds: number;
  startedAt: string;
  daily: { scheduled: boolean; lastRunAt: string | null; lastStatus: 'running' | 'ok' | 'partial' | 'failed' | null; stalled: boolean; lastSuccessAt: string | null };
  /** null when the records could not be read (unknown, never zero). */
  market: { failed24h: number; runs24h: number; lastRunAt: string | null } | null;
  email: { configured: boolean; dailyLimit: number | null; failed7d: number; pending: number; production: boolean };
  sessions: { active: number; online15m: number; usersActive24h: number; usersActive7d: number } | null;
}

export interface SecurityReadings {
  checkedAt: string;
  failedLogins24h: number;
  rateLimited24h: number;
  mcpAuthFailed24h: number;
}

export interface MonitoringReadings {
  database: DatabaseReadings;
  application: ApplicationReadings;
  /** null when the security log could not be read. */
  security: SecurityReadings | null;
  /** The host collector's readings; null until it is installed and readable. */
  server: null;
}

export interface MonitoringHealth {
  overall: HealthState;
  parts: Record<MonitoringPartKey, MonitoringPart>;
}

const hoursSince = (iso: string | null, now: Date) => (iso ? (now.getTime() - new Date(iso).getTime()) / 3_600_000 : null);
const round1 = (n: number) => Number(n.toFixed(1));

function databaseChecks(db: DatabaseReadings, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const at = db.checkedAt;
  const live = (c: Omit<MonitoringCheck, 'freshness'>) => monitoringCheck({ ...c, maxAgeSeconds: MONITORING_MAX_AGE.live, now });
  const conn = db.connections;
  const connPct = conn && conn.max > 0 ? round1((conn.total / conn.max) * 100) : null;
  return [
    live({ key: 'db.reachable', state: db.reachable ? 'healthy' : 'critical', value: db.reachable ? 'up' : 'down', unit: 'text', threshold: null, reason: db.reachable ? null : 'unreachable', source: 'database', checkedAt: at }),
    live({ key: 'db.latency', state: db.reachable ? stateFor('dbLatencyMs', db.latencyMs, th) : 'unknown', value: db.latencyMs, unit: 'ms', threshold: 'dbLatencyMs', reason: db.reachable ? null : 'unreachable', source: 'database', checkedAt: at }),
    live({
      key: 'db.connections',
      state: connPct === null ? 'unknown' : stateFor('dbConnectionsPct', connPct, th),
      value: connPct,
      unit: 'pct',
      threshold: 'dbConnectionsPct',
      reason: connPct === null ? 'not_available' : null,
      detail: conn ? { ...conn } : undefined,
      source: 'database',
      checkedAt: at,
    }),
    live({
      key: 'db.longQueries',
      state: db.longQueries === null ? 'unknown' : stateFor('dbLongQueries', db.longQueries, th),
      value: db.longQueries,
      unit: 'count',
      threshold: 'dbLongQueries',
      reason: db.longQueries === null ? 'not_available' : null,
      detail: { seconds: LONG_QUERY_SECONDS },
      source: 'database',
      checkedAt: at,
    }),
    live({
      key: 'db.cacheHit',
      state: db.cacheHitPct === null ? 'unknown' : stateFor('dbCacheHitPct', db.cacheHitPct, th),
      value: db.cacheHitPct,
      unit: 'pct',
      threshold: 'dbCacheHitPct',
      reason: db.cacheHitPct === null ? 'not_available' : null,
      source: 'database',
      checkedAt: at,
    }),
    // A 24-hour delta needs a sample about a day old: until then it is unknown, not zero.
    live({
      key: 'db.deadlocks',
      state: db.deadlocks24h === null ? 'unknown' : stateFor('dbDeadlocks24h', db.deadlocks24h, th),
      value: db.deadlocks24h,
      unit: 'count',
      threshold: 'dbDeadlocks24h',
      reason: db.deadlocks24h === null ? 'no_history_yet' : null,
      detail: { since: db.deadlocksSince },
      source: 'samples',
      checkedAt: db.deadlocks24h === null ? null : at,
    }),
    live({
      key: 'db.size',
      state: db.sizeBytes === null ? 'unknown' : 'healthy',
      value: db.sizeBytes,
      unit: 'bytes',
      threshold: null,
      reason: db.sizeBytes === null ? 'not_available' : null,
      detail: { before: db.sizeBytesBefore, beforeAt: db.sizeBeforeAt },
      source: 'database',
      checkedAt: at,
    }),
    live({
      key: 'db.migrations',
      state: db.migrationsPending.length ? 'critical' : 'healthy',
      value: db.migrationsPending.length,
      unit: 'count',
      threshold: null,
      reason: db.migrationsPending.length ? 'pending' : null,
      detail: { ids: db.migrationsPending.join(', ') || null },
      source: 'database',
      checkedAt: at,
    }),
    live({
      key: 'db.pool',
      state: db.pool === null ? 'unknown' : db.pool.waiting > 0 ? 'warning' : 'healthy',
      value: db.pool === null ? null : db.pool.total,
      unit: 'count',
      threshold: null,
      reason: db.pool === null ? 'not_applicable' : db.pool.waiting > 0 ? 'waiting' : null,
      detail: db.pool ? { ...db.pool } : undefined,
      source: 'api',
      checkedAt: at,
    }),
  ];
}

function applicationChecks(a: ApplicationReadings, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const live = (c: Omit<MonitoringCheck, 'freshness'>) => monitoringCheck({ ...c, maxAgeSeconds: MONITORING_MAX_AGE.live, now });
  const d = a.daily;
  const sinceRun = hoursSince(d.lastRunAt, now);
  let dailyState: HealthState;
  let dailyReason: string | null;
  if (!d.scheduled) [dailyState, dailyReason] = ['warning', 'not_scheduled'];
  else if (d.stalled) [dailyState, dailyReason] = ['critical', 'stalled'];
  else if (d.lastStatus === 'failed') [dailyState, dailyReason] = ['critical', 'failed'];
  else if (d.lastRunAt === null) [dailyState, dailyReason] = ['warning', 'never_ran'];
  else {
    const overdue = stateFor('dailyJobOverdueHours', sinceRun, th);
    dailyState = combineStates([d.lastStatus === 'partial' ? 'warning' : 'healthy', overdue]);
    dailyReason = overdue !== 'healthy' ? 'overdue' : d.lastStatus === 'partial' ? 'partial' : null;
  }
  const e = a.email;
  const emailState: HealthState = e.failed7d > 0 || (e.production && !e.configured) ? 'warning' : 'healthy';
  // Paused (daily limit 0) is a deliberate setting, said as such — not a fault.
  const emailReason = e.failed7d > 0 ? 'failed' : e.production && !e.configured ? 'not_configured' : e.dailyLimit === 0 ? 'paused' : null;
  return [
    live({ key: 'app.api', state: 'healthy', value: a.uptimeSeconds, unit: 'seconds', threshold: null, reason: null, detail: { startedAt: a.startedAt }, source: 'api', checkedAt: a.checkedAt }),
    live({
      key: 'app.dailyJob',
      state: dailyState,
      value: sinceRun === null ? null : round1(sinceRun),
      unit: 'hours',
      threshold: 'dailyJobOverdueHours',
      reason: dailyReason,
      detail: { lastRunAt: d.lastRunAt, lastSuccessAt: d.lastSuccessAt, lastStatus: d.lastStatus },
      source: 'records',
      checkedAt: a.checkedAt,
    }),
    live({
      key: 'app.market',
      state: a.market ? stateFor('marketFailed24h', a.market.failed24h, th) : 'unknown',
      value: a.market?.failed24h ?? null,
      unit: 'count',
      threshold: 'marketFailed24h',
      reason: a.market ? null : 'not_available',
      detail: a.market ? { runs24h: a.market.runs24h, lastRunAt: a.market.lastRunAt } : undefined,
      source: 'records',
      checkedAt: a.checkedAt,
    }),
    live({ key: 'app.email', state: emailState, value: e.failed7d, unit: 'count', threshold: null, reason: emailReason, detail: { pending: e.pending, dailyLimit: e.dailyLimit }, source: 'records', checkedAt: a.checkedAt }),
    live({
      key: 'app.sessions',
      state: a.sessions ? 'healthy' : 'unknown',
      value: a.sessions?.active ?? null,
      unit: 'count',
      threshold: null,
      reason: a.sessions ? null : 'not_available',
      detail: a.sessions ? { ...a.sessions } : undefined,
      source: 'records',
      checkedAt: a.checkedAt,
    }),
  ];
}

function securityChecks(s: SecurityReadings | null, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  if (!s) {
    return [monitoringCheck({ key: 'sec.failedLogins', state: 'unknown', value: null, unit: 'count', threshold: 'failedLogins24h', reason: 'not_available', source: 'records', checkedAt: null, maxAgeSeconds: MONITORING_MAX_AGE.live, now })];
  }
  return [
    monitoringCheck({
      key: 'sec.failedLogins',
      state: stateFor('failedLogins24h', s.failedLogins24h, th),
      value: s.failedLogins24h,
      unit: 'count',
      threshold: 'failedLogins24h',
      reason: null,
      detail: { rateLimited: s.rateLimited24h, mcpAuthFailed: s.mcpAuthFailed24h },
      source: 'records',
      checkedAt: s.checkedAt,
      maxAgeSeconds: MONITORING_MAX_AGE.live,
      now,
    }),
  ];
}

/** Every part's checks and states, and the overall state (the worst part). */
export function evaluateMonitoring(r: MonitoringReadings, th: MonitoringThresholds, now: Date): MonitoringHealth {
  const server: MonitoringCheck[] =
    r.server === null
      ? [monitoringCheck({ key: 'server.collector', state: 'unknown', value: null, unit: 'text', threshold: null, reason: 'collector_unavailable', source: 'host', checkedAt: null, maxAgeSeconds: 0, now })]
      : [];
  const parts: Record<MonitoringPartKey, MonitoringPart> = {
    server: monitoringPart(server),
    database: monitoringPart(databaseChecks(r.database, th, now)),
    application: monitoringPart(applicationChecks(r.application, th, now)),
    security: monitoringPart(securityChecks(r.security, th, now)),
  };
  return { overall: combineStates(MONITORING_PARTS.map((k) => parts[k].state)), parts };
}
