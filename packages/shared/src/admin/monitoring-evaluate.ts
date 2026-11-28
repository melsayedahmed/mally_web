/**
 * The health of each part of the system from the readings the API gathers (the database, the application's
 * records and its own request metrics, the security log) and the host's monitoring folder (an unprivileged
 * collector and a root monitor, each reading only what it needs). Pure: the same readings and thresholds
 * always give the same states, so it is tested without a server.
 *
 * Sections: server (the host and its containers), database, application (performance), errors, security,
 * backup, deployments, jobs (background jobs and integrations). A missing or old reading is unknown, never
 * healthy; a reading that could not be taken says why.
 */
import {
  type HealthState,
  type MonitoringCheck,
  type MonitoringPart,
  type MonitoringPartKey,
  type MonitoringThresholds,
  type ThresholdKey,
  MONITORING_PARTS,
  combineStates,
  monitoringCheck,
  monitoringPart,
  stateFor,
} from './monitoring';
import type { HttpReadings } from './observability';

/** How old a reading may be before it says nothing about now (seconds). */
export const MONITORING_MAX_AGE = {
  /** Asked of the database / API on this request (the status is cached briefly). */
  live: 120,
  /** History samples, taken every MONITORING_SAMPLE_MINUTES (three missed samples = stale). */
  samples: 3 * 5 * 60,
  /** Docker's disk usage is measured once an hour by the root monitor. */
  dockerDisk: 2 * 3600,
} as const;
/** The API stores a database and an application sample this often, and keeps MONITORING_RETENTION_DAYS of them. */
export const MONITORING_SAMPLE_MINUTES = 5;
export const MONITORING_RETENTION_DAYS = 30;
/** A query still running after this long counts as long-running. */
export const LONG_QUERY_SECONDS = 30;
/** The live request figures cover this many minutes. */
export const HTTP_WINDOW_MINUTES = 60;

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

/** Background work the API can see in its records (null: could not be read — unknown, never zero). */
export interface JobsReadings {
  checkedAt: string;
  /** The news sources' refresh (every 20 minutes inside the API). */
  news: { lastRunAt: string | null; lastOkAt: string | null; lastStatus: string | null; runs24h: number; failed24h: number } | null;
  /** The newest history samples the API stored (the sampler's own health). */
  samples: { database: string | null; application: string | null } | null;
  /** Market-data providers: the latest run of each. */
  providers: { provider: string; kind: string; status: string; at: string }[] | null;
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
  /** The API's own request figures over the last HTTP_WINDOW_MINUTES (null where it does not measure them). */
  http: HttpReadings | null;
  jobs: JobsReadings | null;
}

export interface SecurityReadings {
  checkedAt: string;
  failedLogins24h: number;
  rateLimited24h: number;
  mcpAuthFailed24h: number;
}

/** A network interface: totals and the rates since the collector's previous reading. */
export interface NetInterfaceReading {
  name: string;
  rxBytes: number;
  txBytes: number;
  rxBps: number | null;
  txBps: number | null;
  errors: number;
  drops: number;
  /** New errors + drops since the previous reading (null on the first one). */
  newProblems: number | null;
}
/** A whole disk: throughput and busy time since the previous reading. */
export interface DiskIoReading {
  name: string;
  readBps: number | null;
  writeBps: number | null;
  utilPct: number | null;
}

/**
 * The unprivileged host collector's reading (deploy/vps/scripts/host-metrics.sh, every 5 minutes): /proc and the
 * root filesystem's usage, the OS release and the public certificate's expiry. Each value is null when it could
 * not be read.
 */
export interface ServerReadings {
  checkedAt: string;
  os: { name: string | null; kernel: string | null; arch: string | null } | null;
  /** Average CPU use since the previous reading. */
  cpuPct: number | null;
  cores: number | null;
  load: { one: number; five: number; fifteen: number } | null;
  memory: { totalBytes: number; availableBytes: number; swapTotalBytes: number; swapUsedBytes: number } | null;
  disk: { totalBytes: number; usedBytes: number } | null;
  inodes: { total: number; used: number } | null;
  network: NetInterfaceReading[] | null;
  diskIo: DiskIoReading[] | null;
  uptimeSeconds: number | null;
  cert: { notAfter: string | null; daysLeft: number | null; error: string | null } | null;
}

/** A Mally container as the root monitor saw it (state and resource use; no environment, no logs). */
export interface ContainerReading {
  name: string;
  status: string;
  health: string | null;
  restarts: number;
  image: string | null;
  startedAt: string | null;
  cpuPct: number | null;
  memUsedBytes: number | null;
  memLimitBytes: number | null;
  failingStreak: number | null;
  oomKilled: boolean | null;
  exitCode: number | null;
}

/**
 * The root monitor's reading (deploy/vps/scripts/monitor.sh, every 5 minutes): only what needs root — the Docker
 * API (containers, their resource use, disk usage), the backup status files (root-only directories), the
 * firewall and fail2ban, services and pending updates, the deployment checkout, and the database's own view of
 * all its sessions (as its superuser, counts only).
 */
export interface HostRootReadings {
  checkedAt: string;
  containers: ContainerReading[] | null;
  /** Containers that stopped with an error exit code (not 0 or 143, a clean stop) in the last 24 hours. */
  unexpectedExits24h: number | null;
  /** Docker's disk usage (measured hourly; checkedAt is when). */
  docker: { checkedAt: string; imagesCount: number | null; imagesBytes: number | null; imagesReclaimableBytes: number | null; containersBytes: number | null; volumesCount: number | null; volumesBytes: number | null; buildCacheBytes: number | null } | null;
  /** All database sessions (every login), waiting locks and the oldest open transaction. */
  postgres: { total: number; active: number; idle: number; idleInTransaction: number; waiting: number; max: number; waitingLocks: number; oldestXactSeconds: number | null; tempBytes: number | null } | null;
  firewallActive: boolean | null;
  fail2ban: { jails: number; banned: number } | null;
  services: { fail2ban: boolean | null; ssh: boolean | null; docker: boolean | null } | null;
  updates: { total: number; security: number } | null;
  rebootRequired: boolean | null;
  /** The host's scheduled jobs (systemd timers) and their last result. */
  timers: { unit: string; active: boolean; lastRunAt: string | null; result: string | null }[] | null;
  deployedCommit: string | null;
  /** main on GitHub (null when it could not be asked). */
  mainCommit: string | null;
  /** The nightly dump: written, checked with pg_restore --list (status "ok" only then), and copied to the mirror. */
  backup: { status: 'ok' | 'failed' | 'missing'; at: string | null; name: string | null; sizeBytes: number | null; mirrorVerified: boolean | null };
  /** The nightly dumps kept on the server. */
  backupsKept: { count: number; totalBytes: number } | null;
  /** The encrypted copy for off the server (only the public certificate is on the server). */
  encrypted: { status: 'ok' | 'failed' | 'missing'; at: string | null; name: string | null };
}

/** The last restore test (deploy/vps/scripts/backup-restore-test.sh, run by a person): a dump restored into a throwaway database. */
export interface RestoreTestReading {
  status: 'ok' | 'failed';
  testedAt: string;
  dump: string | null;
  durationSeconds: number | null;
  tables: number | null;
  migrations: number | null;
  lastMigration: string | null;
  error: string | null;
}

/**
 * One deployment, automatic (GitHub Actions → ci-deploy.sh) or manual (a person on the server).
 * `source` is "log" for entries rebuilt from the deploy logs after the fact.
 */
export interface DeployRecord {
  at: string;
  kind: 'auto' | 'manual';
  commit: string;
  previous: string | null;
  exitCode: number;
  result: 'deployed' | 'already_deployed' | 'rolled_back' | 'failed' | 'needs_approval' | 'needs_manual' | 'refused';
  message: string | null;
  durationSeconds: number | null;
  source: 'recorded' | 'log';
}

/** What the API could read from the host's monitoring folder (mounted read-only into the API). */
export interface HostFiles {
  /** The folder is mounted and readable. false (e.g. local development): every host reading is unknown. */
  available: boolean;
  /** When the API read the files. */
  readAt: string;
  /** null: the collector's file is missing or unreadable. */
  server: ServerReadings | null;
  root: HostRootReadings | null;
  /** null: no restore test has ever run. */
  restoreTest: RestoreTestReading | null;
}

export interface MonitoringReadings {
  database: DatabaseReadings;
  application: ApplicationReadings;
  /** null when the security log could not be read. */
  security: SecurityReadings | null;
  host: HostFiles;
  deployments: { available: boolean; records: DeployRecord[] };
}

export interface MonitoringHealth {
  overall: HealthState;
  parts: Record<MonitoringPartKey, MonitoringPart>;
}

const hoursSince = (iso: string | null, now: Date) => (iso ? (now.getTime() - new Date(iso).getTime()) / 3_600_000 : null);
const minutesSince = (iso: string | null, now: Date) => (iso ? (now.getTime() - new Date(iso).getTime()) / 60_000 : null);
const round1 = (n: number) => Number(n.toFixed(1));
const pctOf = (part: number, whole: number) => (whole > 0 ? round1((part / whole) * 100) : null);
type CheckInput = Omit<MonitoringCheck, 'freshness'>;

const unavailable = (key: string, unit: MonitoringCheck['unit'], threshold: MonitoringCheck['threshold'], source: MonitoringCheck['source'], now: Date) =>
  monitoringCheck({ key, state: 'unknown', value: null, unit, threshold, reason: 'collector_unavailable', source, checkedAt: null, maxAgeSeconds: 0, now });

// ---------------------------------------------------------------- database

function databaseChecks(db: DatabaseReadings, h: HostFiles, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const at = db.checkedAt;
  const live = (c: CheckInput) => monitoringCheck({ ...c, maxAgeSeconds: MONITORING_MAX_AGE.live, now });
  const conn = db.connections;
  const connPct = conn && conn.max > 0 ? round1((conn.total / conn.max) * 100) : null;
  const checks = [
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
  // Every session of every login, waiting locks and the oldest transaction: the database's superuser view, read by the root monitor.
  const p = h.root?.postgres ?? null;
  const maxAgeSeconds = th.collectorStaleMinutes.warning * 60;
  const fromMonitor = (c: Omit<CheckInput, 'source' | 'checkedAt'>) =>
    !h.available || !h.root ? unavailable(c.key, c.unit, c.threshold, 'host', now) : monitoringCheck({ ...c, source: 'host', checkedAt: h.root.checkedAt, maxAgeSeconds, now });
  const oldestMin = p?.oldestXactSeconds === null || p?.oldestXactSeconds === undefined ? null : round1(p.oldestXactSeconds / 60);
  checks.push(
    fromMonitor({
      key: 'db.sessions',
      state: p ? 'healthy' : 'unknown',
      value: p ? p.total : null,
      unit: 'count',
      threshold: null,
      reason: p ? null : 'not_available',
      detail: p ? { active: p.active, idle: p.idle, idleInTransaction: p.idleInTransaction, waiting: p.waiting, max: p.max, tempBytes: p.tempBytes } : undefined,
    }),
    fromMonitor({ key: 'db.waitingLocks', state: p ? stateFor('dbWaitingLocks', p.waitingLocks, th) : 'unknown', value: p?.waitingLocks ?? null, unit: 'count', threshold: 'dbWaitingLocks', reason: p ? null : 'not_available' }),
    fromMonitor({
      key: 'db.oldestXact',
      state: !p ? 'unknown' : oldestMin === null ? 'healthy' : stateFor('dbOldestXactMinutes', oldestMin, th),
      value: oldestMin,
      unit: 'minutes',
      threshold: 'dbOldestXactMinutes',
      reason: !p ? 'not_available' : oldestMin === null ? 'none_open' : null,
    }),
  );
  return checks;
}

// ---------------------------------------------------------------- application performance and errors

function performanceChecks(a: ApplicationReadings, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const live = (c: CheckInput) => monitoringCheck({ ...c, maxAgeSeconds: MONITORING_MAX_AGE.live, now });
  const h = a.http;
  const checks = [live({ key: 'app.api', state: 'healthy', value: a.uptimeSeconds, unit: 'seconds', threshold: null, reason: null, detail: { startedAt: a.startedAt }, source: 'api', checkedAt: a.checkedAt })];
  if (!h) {
    checks.push(
      live({ key: 'perf.requests', state: 'unknown', value: null, unit: 'perMin', threshold: null, reason: 'not_measured', source: 'requests', checkedAt: null }),
      live({ key: 'perf.p95', state: 'unknown', value: null, unit: 'ms', threshold: 'p95Ms', reason: 'not_measured', source: 'requests', checkedAt: null }),
      live({ key: 'perf.latency', state: 'unknown', value: null, unit: 'ms', threshold: null, reason: 'not_measured', source: 'requests', checkedAt: null }),
      live({ key: 'perf.eventLoop', state: 'unknown', value: null, unit: 'ms', threshold: 'eventLoopP99Ms', reason: 'not_measured', source: 'requests', checkedAt: null }),
    );
  } else {
    const quiet = h.requests === 0;
    checks.push(
      live({ key: 'perf.requests', state: 'healthy', value: h.perMinute, unit: 'perMin', threshold: null, reason: null, detail: { requests: h.requests, minutes: h.windowMinutes }, source: 'requests', checkedAt: h.checkedAt }),
      // No request in the window: the latency is not known (said so), never shown as healthy.
      live({ key: 'perf.p95', state: quiet ? 'unknown' : stateFor('p95Ms', h.p95Ms, th), value: h.p95Ms, unit: 'ms', threshold: 'p95Ms', reason: quiet ? 'no_requests' : null, detail: { minutes: h.windowMinutes, requests: h.requests, lowSample: h.lowSample ? 'yes' : 'no', above: h.p95Above ? 'yes' : 'no' }, source: 'requests', checkedAt: h.checkedAt }),
      live({
        key: 'perf.latency',
        state: quiet ? 'unknown' : 'healthy',
        value: h.avgMs,
        unit: 'ms',
        threshold: null,
        reason: quiet ? 'no_requests' : null,
        detail: { p50: h.p50Ms, p99: h.p99Ms, max: h.maxMs, p50Above: h.p50Above ? 'yes' : 'no', p99Above: h.p99Above ? 'yes' : 'no' },
        source: 'requests',
        checkedAt: h.checkedAt,
      }),
      // The single JavaScript thread: a long computation delays every other request (and the health check).
      live({
        key: 'perf.eventLoop',
        state: h.eventLoop ? stateFor('eventLoopP99Ms', h.eventLoop.p99Ms, th) : 'unknown',
        value: h.eventLoop?.p99Ms ?? null,
        unit: 'ms',
        threshold: 'eventLoopP99Ms',
        reason: h.eventLoop ? null : 'not_measured',
        detail: h.eventLoop ? { mean: h.eventLoop.meanMs, max: h.eventLoop.maxMs } : undefined,
        source: 'requests',
        checkedAt: h.checkedAt,
      }),
    );
    // Requests that waited for a database connection (the pool was full) at the busiest moment — only where
    // there is a pool (PostgreSQL; PGlite has none, so nothing to report rather than an unknown).
    if (h.pool) checks.push(
      live({
        key: 'perf.dbPool',
        state: stateFor('dbPoolWaiting', h.pool.peakWaiting, th),
        value: h.pool.peakWaiting,
        unit: 'count',
        threshold: 'dbPoolWaiting',
        reason: null,
        detail: { size: h.pool.size, peakInUse: h.pool.peakInUse, meanWaiting: h.pool.meanWaiting },
        source: 'requests',
        checkedAt: h.checkedAt,
      }),
    );
  }
  checks.push(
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
  );
  return checks;
}

function errorChecks(a: ApplicationReadings, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const live = (c: CheckInput) => monitoringCheck({ ...c, maxAgeSeconds: MONITORING_MAX_AGE.live, now });
  const h = a.http;
  if (!h) {
    return ['err.rate5xx', 'err.exceptions', 'err.timeouts', 'err.rate4xx'].map((key) =>
      live({ key, state: 'unknown', value: null, unit: key.startsWith('err.rate') ? 'pct' : 'count', threshold: null, reason: 'not_measured', source: 'requests', checkedAt: null }),
    );
  }
  const quiet = h.requests === 0;
  const timeouts = h.timeouts + h.aborted;
  return [
    // With no request at all, there was no failed one: that is known (0), not a rate.
    live({
      key: 'err.rate5xx',
      state: quiet ? 'healthy' : stateFor('http5xxPct', h.rate5xxPct, th),
      value: h.rate5xxPct,
      unit: 'pct',
      threshold: 'http5xxPct',
      reason: quiet ? 'no_requests' : null,
      detail: { count: h.byClass['5xx'], requests: h.requests, minutes: h.windowMinutes },
      source: 'requests',
      checkedAt: h.checkedAt,
    }),
    live({ key: 'err.exceptions', state: stateFor('appExceptions1h', h.exceptions, th), value: h.exceptions, unit: 'count', threshold: 'appExceptions1h', reason: null, detail: { minutes: h.windowMinutes }, source: 'requests', checkedAt: h.checkedAt }),
    live({ key: 'err.timeouts', state: stateFor('requestTimeouts1h', timeouts, th), value: timeouts, unit: 'count', threshold: 'requestTimeouts1h', reason: null, detail: { timeouts: h.timeouts, aborted: h.aborted, minutes: h.windowMinutes }, source: 'requests', checkedAt: h.checkedAt }),
    // Client errors (sign-in needed, validation) are normal traffic: shown, not alerted on.
    live({ key: 'err.rate4xx', state: 'healthy', value: h.rate4xxPct, unit: 'pct', threshold: null, reason: quiet ? 'no_requests' : null, detail: { count: h.byClass['4xx'], requests: h.requests }, source: 'requests', checkedAt: h.checkedAt }),
  ];
}

// ---------------------------------------------------------------- background jobs and integrations

function jobChecks(a: ApplicationReadings, h: HostFiles, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const live = (c: CheckInput) => monitoringCheck({ ...c, maxAgeSeconds: MONITORING_MAX_AGE.live, now });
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
  const j = a.jobs;
  const news = j?.news ?? null;
  const newsAge = news ? hoursSince(news.lastOkAt, now) : null;
  const samples = j?.samples ?? null;
  const sampleAge = (iso: string | null) => minutesSince(iso, now);
  const dbAge = samples ? sampleAge(samples.database) : null;
  const appAge = samples ? sampleAge(samples.application) : null;
  const late = (m: number | null) => m === null || m > (MONITORING_MAX_AGE.samples / 60);
  // Just after the API starts, its first sample is a minute away: not yet a fault.
  const young = a.uptimeSeconds < 2 * 60;
  const samplerState: HealthState = !samples ? 'unknown' : !late(dbAge) && !late(appAge) ? 'healthy' : young ? 'unknown' : 'warning';
  const checks = [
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
    live({
      key: 'jobs.news',
      state: !j ? 'unknown' : !news ? 'unknown' : news.lastOkAt === null ? 'warning' : stateFor('newsAgeHours', newsAge, th),
      value: newsAge === null ? null : round1(newsAge),
      unit: 'hours',
      threshold: 'newsAgeHours',
      reason: !j || !news ? 'not_available' : news.lastOkAt === null ? 'never_ran' : stateFor('newsAgeHours', newsAge, th) === 'healthy' ? null : 'overdue',
      detail: news ? { lastRunAt: news.lastRunAt, lastStatus: news.lastStatus, runs24h: news.runs24h, failed24h: news.failed24h } : undefined,
      source: 'records',
      checkedAt: j?.checkedAt ?? null,
    }),
    live({
      key: 'jobs.sampler',
      state: samplerState,
      value: dbAge === null && appAge === null ? null : round1(Math.max(dbAge ?? 0, appAge ?? 0)),
      unit: 'minutes',
      threshold: null,
      reason: !samples ? 'not_available' : samplerState === 'healthy' ? null : young ? 'just_started' : 'sampler_late',
      detail: samples ? { database: samples.database, application: samples.application } : undefined,
      source: 'samples',
      checkedAt: j?.checkedAt ?? null,
    }),
    live({ key: 'app.email', state: emailState, value: e.failed7d, unit: 'count', threshold: null, reason: emailReason, detail: { pending: e.pending, dailyLimit: e.dailyLimit }, source: 'records', checkedAt: a.checkedAt }),
  ];
  // The host's scheduled jobs (nightly backup encryption, the monitors themselves): a failed or stopped timer.
  const r = h.root;
  const timers = r?.timers ?? null;
  const bad = timers ? timers.filter((t) => !t.active || (t.result !== null && t.result !== 'success')) : [];
  checks.push(
    !h.available || !r
      ? unavailable('jobs.timers', 'count', null, 'host', now)
      : monitoringCheck({
          key: 'jobs.timers',
          state: timers === null ? 'unknown' : bad.length ? 'warning' : 'healthy',
          value: timers === null ? null : timers.length - bad.length,
          unit: 'count',
          threshold: null,
          reason: timers === null ? 'not_available' : bad.length ? 'timer_failed' : null,
          detail: timers ? { total: timers.length, failing: bad.map((t) => `${t.unit}: ${t.active ? t.result : 'inactive'}`).join(', ') || null } : undefined,
          source: 'host',
          checkedAt: r.checkedAt,
          maxAgeSeconds: th.collectorStaleMinutes.warning * 60,
          now,
        }),
  );
  return checks;
}

// ---------------------------------------------------------------- server: host and containers

/**
 * A collector's own health: how long since it last wrote (the API reads its file now, so this check is always
 * fresh). Missing while the folder is mounted means it is not running: critical.
 */
function collectorCheck(key: string, at: string | null, available: boolean, readAt: string, th: MonitoringThresholds, now: Date): MonitoringCheck {
  if (!available) return unavailable(key, 'minutes', 'collectorStaleMinutes', 'host', now);
  const age = minutesSince(at, now);
  return monitoringCheck({
    key,
    state: age === null ? 'critical' : stateFor('collectorStaleMinutes', age, th),
    value: age === null ? null : round1(Math.max(0, age)),
    unit: 'minutes',
    threshold: 'collectorStaleMinutes',
    reason: age === null ? 'not_running' : stateFor('collectorStaleMinutes', age, th) === 'healthy' ? null : 'collector_late',
    detail: { lastReadingAt: at },
    source: 'host',
    checkedAt: readAt,
    maxAgeSeconds: MONITORING_MAX_AGE.live,
    now,
  });
}

function serverChecks(h: HostFiles, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const checks = [collectorCheck('server.collector', h.server?.checkedAt ?? null, h.available, h.readAt, th, now), collectorCheck('server.monitor', h.root?.checkedAt ?? null, h.available, h.readAt, th, now)];
  const maxAgeSeconds = th.collectorStaleMinutes.warning * 60;
  const s = h.server;
  const fromCollector = (c: Omit<CheckInput, 'source' | 'checkedAt'>) => (!h.available || !s ? unavailable(c.key, c.unit, c.threshold, 'host', now) : monitoringCheck({ ...c, source: 'host', checkedAt: s.checkedAt, maxAgeSeconds, now }));
  const metric = (key: string, threshold: ThresholdKey, value: number | null, unit: MonitoringCheck['unit'], detail?: MonitoringCheck['detail']) =>
    fromCollector({ key, state: value === null ? 'unknown' : stateFor(threshold, value, th), value, unit, threshold, reason: value === null ? 'not_available' : null, detail });
  const mem = s?.memory ?? null;
  const memPct = mem ? pctOf(mem.totalBytes - mem.availableBytes, mem.totalBytes) : null;
  const disk = s?.disk ?? null;
  const diskPct = disk ? pctOf(disk.usedBytes, disk.totalBytes) : null;
  const inodes = s?.inodes ?? null;
  const inodePct = inodes ? pctOf(inodes.used, inodes.total) : null;
  const perCore = s?.load && s.cores ? Number((s.load.one / s.cores).toFixed(2)) : null;
  const io = s?.diskIo ?? null;
  const busiest = io?.length ? io.reduce((a, b) => ((b.utilPct ?? -1) > (a.utilPct ?? -1) ? b : a)) : null;
  const net = s?.network ?? null;
  const sum = (f: (n: NetInterfaceReading) => number | null) => (net && net.length && net.every((n) => f(n) !== null) ? net.reduce((t, n) => t + (f(n) ?? 0), 0) : null);
  const rx = sum((n) => n.rxBps);
  const tx = sum((n) => n.txBps);
  const netProblems = net ? net.reduce((t, n) => t + (n.newProblems ?? 0), 0) : null;
  const os = s?.os ?? null;
  checks.push(
    fromCollector({
      key: 'server.os',
      state: os?.name ? 'healthy' : 'unknown',
      value: os?.name ?? null,
      unit: 'text',
      threshold: null,
      reason: os?.name ? null : 'not_available',
      detail: os ? { kernel: os.kernel, arch: os.arch } : undefined,
    }),
    metric('server.cpu', 'cpuPct', s?.cpuPct ?? null, 'pct', { cores: s?.cores ?? null }),
    metric('server.memory', 'memoryPct', memPct, 'pct', mem ? { total: mem.totalBytes, available: mem.availableBytes, swapTotal: mem.swapTotalBytes, swapUsed: mem.swapUsedBytes } : undefined),
    metric('server.disk', 'diskPct', diskPct, 'pct', disk ? { total: disk.totalBytes, used: disk.usedBytes } : undefined),
    metric('server.inodes', 'inodePct', inodePct, 'pct', inodes ? { total: inodes.total, used: inodes.used } : undefined),
    metric('server.diskio', 'diskIoUtilPct', busiest?.utilPct ?? null, 'pct', busiest ? { device: busiest.name, read: busiest.readBps, write: busiest.writeBps } : undefined),
    fromCollector({
      key: 'server.network',
      state: rx === null || tx === null ? 'unknown' : netProblems ? 'warning' : 'healthy',
      value: rx === null || tx === null ? null : Number((rx + tx).toFixed(0)),
      unit: 'bps',
      threshold: null,
      reason: !net || !net.length ? 'not_available' : rx === null ? 'first_reading' : netProblems ? 'net_errors' : null,
      detail: net ? { rx, tx, interfaces: net.map((n) => n.name).join(', ') || null, problems: netProblems } : undefined,
    }),
    metric('server.load', 'loadPerCore', perCore, 'ratio', s?.load ? { one: s.load.one, five: s.load.five, fifteen: s.load.fifteen, cores: s.cores } : undefined),
    fromCollector({ key: 'server.uptime', state: s?.uptimeSeconds === null || s?.uptimeSeconds === undefined ? 'unknown' : 'healthy', value: s?.uptimeSeconds ?? null, unit: 'seconds', threshold: null, reason: s?.uptimeSeconds === null ? 'not_available' : null }),
  );

  const r = h.root;
  const rootCheck = (c: Omit<CheckInput, 'source' | 'checkedAt'>) => (!h.available || !r ? unavailable(c.key, c.unit, c.threshold, 'host', now) : monitoringCheck({ ...c, source: 'host', checkedAt: r.checkedAt, maxAgeSeconds, now }));
  const cs = r?.containers ?? null;
  const exits = r?.unexpectedExits24h ?? null;
  const down = cs ? cs.filter((c) => c.status !== 'running' || (c.health !== null && c.health !== 'healthy')) : [];
  // Memory against each container's own limit (a container without one is measured against nothing).
  const withLimit = cs ? cs.filter((c) => c.memUsedBytes !== null && c.memLimitBytes !== null && c.memLimitBytes > 0) : [];
  const fullest = withLimit.length ? withLimit.reduce((a, b) => (b.memUsedBytes! / b.memLimitBytes! > a.memUsedBytes! / a.memLimitBytes! ? b : a)) : null;
  const fullestPct = fullest ? pctOf(fullest.memUsedBytes!, fullest.memLimitBytes!) : null;
  checks.push(
    rootCheck({
      key: 'server.containers',
      state: cs === null ? 'unknown' : down.length ? 'critical' : 'healthy',
      value: cs === null ? null : cs.length - down.length,
      unit: 'count',
      threshold: null,
      reason: cs === null ? 'not_available' : down.length ? 'containers_down' : null,
      detail: cs ? { total: cs.length, down: down.map((c) => `${c.name}: ${c.status}${c.health ? `/${c.health}` : ''}`).join(', ') || null } : undefined,
    }),
    rootCheck({
      key: 'server.restarts',
      state: exits === null ? 'unknown' : stateFor('containerRestarts24h', exits, th),
      value: exits,
      unit: 'count',
      threshold: 'containerRestarts24h',
      reason: exits === null ? 'not_available' : null,
      detail: cs ? { restarts: cs.reduce((t, c) => t + c.restarts, 0) } : undefined,
    }),
    rootCheck({
      key: 'server.containerMemory',
      state: fullestPct === null ? 'unknown' : stateFor('containerMemoryPct', fullestPct, th),
      value: fullestPct,
      unit: 'pct',
      threshold: 'containerMemoryPct',
      reason: fullestPct === null ? 'not_available' : null,
      detail: fullest ? { container: fullest.name, used: fullest.memUsedBytes, limit: fullest.memLimitBytes } : undefined,
    }),
  );
  const dk = r?.docker ?? null;
  checks.push(
    !h.available || !r
      ? unavailable('server.dockerDisk', 'bytes', null, 'host', now)
      : monitoringCheck({
          key: 'server.dockerDisk',
          state: dk?.imagesBytes === null || dk?.imagesBytes === undefined ? 'unknown' : 'healthy',
          value: dk?.imagesBytes ?? null,
          unit: 'bytes',
          threshold: null,
          reason: dk ? null : 'not_available',
          detail: dk ? { images: dk.imagesCount, reclaimable: dk.imagesReclaimableBytes, volumes: dk.volumesBytes, buildCache: dk.buildCacheBytes } : undefined,
          source: 'host',
          checkedAt: dk?.checkedAt ?? null,
          maxAgeSeconds: MONITORING_MAX_AGE.dockerDisk,
          now,
        }),
  );
  return checks;
}

// ---------------------------------------------------------------- security

function securityChecks(s: SecurityReadings | null, h: HostFiles, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const checks: MonitoringCheck[] = [
    !s
      ? monitoringCheck({ key: 'sec.failedLogins', state: 'unknown', value: null, unit: 'count', threshold: 'failedLogins24h', reason: 'not_available', source: 'records', checkedAt: null, maxAgeSeconds: MONITORING_MAX_AGE.live, now })
      : monitoringCheck({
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
  const maxAgeSeconds = th.collectorStaleMinutes.warning * 60;
  const cert = h.server?.cert ?? null;
  const days = cert?.daysLeft ?? null;
  const r = h.root;
  const fromMonitor = (c: Omit<CheckInput, 'source' | 'checkedAt'>) => (!h.available || !r ? unavailable(c.key, c.unit, c.threshold, 'host', now) : monitoringCheck({ ...c, source: 'host', checkedAt: r.checkedAt, maxAgeSeconds, now }));
  const svc = r?.services ?? null;
  const f2bActive = svc?.fail2ban ?? null;
  const u = r?.updates ?? null;
  const reboot = r?.rebootRequired ?? null;
  checks.push(
    !h.available || !h.server
      ? unavailable('sec.cert', 'days', 'certDays', 'host', now)
      : monitoringCheck({
          key: 'sec.cert',
          state: days === null ? 'unknown' : days <= 0 ? 'critical' : stateFor('certDays', days, th),
          value: days,
          unit: 'days',
          threshold: 'certDays',
          reason: days === null ? (cert?.error ? 'cert_unreadable' : 'not_available') : days <= 0 ? 'expired' : null,
          detail: { notAfter: cert?.notAfter ?? null },
          source: 'host',
          checkedAt: h.server.checkedAt,
          maxAgeSeconds,
          now,
        }),
    fromMonitor({
      key: 'sec.firewall',
      state: r?.firewallActive === null || r?.firewallActive === undefined ? 'unknown' : r.firewallActive ? 'healthy' : 'critical',
      value: r?.firewallActive === null || r?.firewallActive === undefined ? null : r.firewallActive ? 'active' : 'inactive',
      unit: 'text',
      threshold: null,
      reason: r?.firewallActive === null || r?.firewallActive === undefined ? 'not_available' : r.firewallActive ? null : 'firewall_inactive',
    }),
    // fail2ban: the service itself must run; its jails and current bans are shown with it.
    fromMonitor({
      key: 'sec.fail2ban',
      state: f2bActive === null ? 'unknown' : !f2bActive ? 'warning' : r?.fail2ban ? 'healthy' : 'unknown',
      value: f2bActive === null ? null : f2bActive ? 'active' : 'inactive',
      unit: 'text',
      threshold: null,
      reason: f2bActive === null ? 'not_available' : !f2bActive ? 'service_inactive' : r?.fail2ban ? null : 'not_available',
      detail: { jails: r?.fail2ban?.jails ?? null, banned: r?.fail2ban?.banned ?? null, ssh: svc?.ssh === null || svc?.ssh === undefined ? null : svc.ssh ? 'active' : 'inactive' },
    }),
    // Pending security updates and a needed reboot are said, not applied (updates are a person's decision).
    fromMonitor({
      key: 'sec.updates',
      state: u === null && reboot === null ? 'unknown' : (u?.security ?? 0) > 0 || reboot ? 'warning' : u === null ? 'unknown' : 'healthy',
      value: u ? u.security : null,
      unit: 'count',
      threshold: null,
      reason: u === null && reboot === null ? 'not_available' : (u?.security ?? 0) > 0 ? 'security_updates' : reboot ? 'reboot_required' : u === null ? 'not_available' : null,
      detail: { total: u?.total ?? null, rebootRequired: reboot === null ? null : reboot ? 'yes' : 'no' },
    }),
  );
  return checks;
}

// ---------------------------------------------------------------- backups

/** Backups, each step on its own: created, verified (pg_restore --list + the mirror copy), the encrypted copy, a real restore. */
function backupChecks(h: HostFiles, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const r = h.root;
  const maxAgeSeconds = th.collectorStaleMinutes.warning * 60;
  if (!h.available || !r) {
    return [
      unavailable('backup.created', 'hours', 'backupAgeHours', 'backup', now),
      unavailable('backup.verified', 'text', null, 'backup', now),
      unavailable('backup.offsite', 'hours', 'backupAgeHours', 'backup', now),
      unavailable('backup.restoreTested', 'days', 'restoreTestAgeDays', 'backup', now),
      unavailable('backup.kept', 'count', null, 'backup', now),
    ];
  }
  const b = r.backup;
  const bAge = hoursSince(b.at, now);
  const e = r.encrypted;
  const eAge = hoursSince(e.at, now);
  const fromMonitor = (c: Omit<CheckInput, 'source' | 'checkedAt'>) => monitoringCheck({ ...c, source: 'backup', checkedAt: r.checkedAt, maxAgeSeconds, now });
  const checks = [
    fromMonitor({
      key: 'backup.created',
      state: b.status === 'ok' ? stateFor('backupAgeHours', bAge, th) : 'critical',
      value: b.status === 'ok' && bAge !== null ? round1(bAge) : null,
      unit: 'hours',
      threshold: 'backupAgeHours',
      reason: b.status === 'failed' ? 'failed' : b.status === 'missing' ? 'never_created' : stateFor('backupAgeHours', bAge, th) === 'healthy' ? null : 'too_old',
      detail: { name: b.name, at: b.at, size: b.sizeBytes },
    }),
    fromMonitor({
      key: 'backup.verified',
      state: b.status !== 'ok' ? 'critical' : b.mirrorVerified === false ? 'warning' : b.mirrorVerified === null ? 'unknown' : 'healthy',
      value: b.status !== 'ok' ? 'no' : 'yes',
      unit: 'text',
      threshold: null,
      reason: b.status !== 'ok' ? 'not_verified' : b.mirrorVerified === false ? 'mirror_missing' : b.mirrorVerified === null ? 'not_available' : null,
      detail: { name: b.name },
    }),
    fromMonitor({
      key: 'backup.offsite',
      state: e.status === 'ok' ? stateFor('backupAgeHours', eAge, th) : 'critical',
      value: e.status === 'ok' && eAge !== null ? round1(eAge) : null,
      unit: 'hours',
      threshold: 'backupAgeHours',
      reason: e.status === 'failed' ? 'failed' : e.status === 'missing' ? 'never_created' : stateFor('backupAgeHours', eAge, th) === 'healthy' ? null : 'too_old',
      detail: { name: e.name, at: e.at },
    }),
  ];
  // Restore-tested only from a real restore's record: a dump that exists or verifies is not a tested restore.
  // One that never ran is a known fact, said as "never" (a warning), never as healthy.
  const t = h.restoreTest;
  const tAge = t ? hoursSince(t.testedAt, now)! / 24 : null;
  checks.push(
    monitoringCheck({
      key: 'backup.restoreTested',
      state: !t ? 'warning' : t.status === 'failed' ? 'critical' : stateFor('restoreTestAgeDays', tAge, th),
      value: !t ? 'never' : t.status === 'ok' && tAge !== null ? round1(tAge) : null,
      unit: !t ? 'text' : 'days',
      threshold: 'restoreTestAgeDays',
      reason: !t ? 'never_tested' : t.status === 'failed' ? 'restore_failed' : stateFor('restoreTestAgeDays', tAge, th) === 'healthy' ? null : 'too_old',
      detail: t ? { at: t.testedAt, dump: t.dump, tables: t.tables, migrations: t.migrations, lastMigration: t.lastMigration, duration: t.durationSeconds, error: t.error } : undefined,
      source: 'backup',
      checkedAt: h.readAt,
      maxAgeSeconds: MONITORING_MAX_AGE.live,
      now,
    }),
    fromMonitor({
      key: 'backup.kept',
      state: r.backupsKept ? (r.backupsKept.count > 0 ? 'healthy' : 'critical') : 'unknown',
      value: r.backupsKept?.count ?? null,
      unit: 'count',
      threshold: null,
      reason: !r.backupsKept ? 'not_available' : r.backupsKept.count > 0 ? null : 'never_created',
      detail: r.backupsKept ? { size: r.backupsKept.totalBytes } : undefined,
    }),
  );
  return checks;
}

// ---------------------------------------------------------------- deployments

const RESULT_STATE: Record<DeployRecord['result'], HealthState> = {
  deployed: 'healthy',
  already_deployed: 'healthy',
  rolled_back: 'warning',
  failed: 'critical',
  needs_approval: 'warning',
  needs_manual: 'warning',
  refused: 'warning',
};

function deploymentChecks(d: MonitoringReadings['deployments'], h: HostFiles, th: MonitoringThresholds, now: Date): MonitoringCheck[] {
  const r = h.root;
  const maxAgeSeconds = th.collectorStaleMinutes.warning * 60;
  const same = r?.deployedCommit && r.mainCommit ? r.deployedCommit === r.mainCommit : null;
  const checks: MonitoringCheck[] = [
    !h.available || !r
      ? unavailable('deploy.version', 'text', null, 'host', now)
      : monitoringCheck({
          key: 'deploy.version',
          state: r.deployedCommit ? (same === null ? 'unknown' : same ? 'healthy' : 'warning') : 'unknown',
          value: r.deployedCommit ? r.deployedCommit.slice(0, 12) : null,
          unit: 'text',
          threshold: null,
          reason: !r.deployedCommit ? 'not_available' : same === null ? 'main_unknown' : same ? null : 'main_ahead',
          detail: { main: r.mainCommit ? r.mainCommit.slice(0, 12) : null },
          source: 'host',
          checkedAt: r.checkedAt,
          maxAgeSeconds,
          now,
        }),
  ];
  const last = d.records[0] ?? null;
  const recent = d.records.filter((x) => new Date(x.at).getTime() >= now.getTime() - 30 * 86_400_000);
  const failures = recent.filter((x) => x.result === 'failed' || x.result === 'rolled_back').length;
  checks.push(
    !d.available
      ? unavailable('deploy.last', 'text', null, 'deploy', now)
      : monitoringCheck({
          key: 'deploy.last',
          state: last ? RESULT_STATE[last.result] : 'unknown',
          value: last ? last.result : null,
          unit: 'text',
          threshold: null,
          reason: last ? null : 'no_history_yet',
          detail: last ? { at: last.at, commit: last.commit.slice(0, 12), kind: last.kind, failures30d: failures, total30d: recent.length } : undefined,
          source: 'deploy',
          checkedAt: h.readAt,
          maxAgeSeconds: MONITORING_MAX_AGE.live,
          now,
        }),
  );
  return checks;
}

/** Every part's checks and states, and the overall state (the worst part). */
export function evaluateMonitoring(r: MonitoringReadings, th: MonitoringThresholds, now: Date): MonitoringHealth {
  const parts: Record<MonitoringPartKey, MonitoringPart> = {
    server: monitoringPart(serverChecks(r.host, th, now)),
    database: monitoringPart(databaseChecks(r.database, r.host, th, now)),
    application: monitoringPart(performanceChecks(r.application, th, now)),
    errors: monitoringPart(errorChecks(r.application, th, now)),
    security: monitoringPart(securityChecks(r.security, r.host, th, now)),
    backup: monitoringPart(backupChecks(r.host, th, now)),
    deployments: monitoringPart(deploymentChecks(r.deployments, r.host, th, now)),
    jobs: monitoringPart(jobChecks(r.application, r.host, th, now)),
  };
  return { overall: combineStates(MONITORING_PARTS.map((k) => parts[k].state)), parts };
}

/** No host folder (local development, or before the collectors are installed). */
export const NO_HOST_FILES = (now: Date): HostFiles => ({ available: false, readAt: now.toISOString(), server: null, root: null, restoreTest: null });
