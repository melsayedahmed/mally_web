/**
 * Monitoring for the admin status page: the readings of the database, the
 * application's own records and the security log, the alert thresholds, and
 * the history samples (every MONITORING_SAMPLE_MINUTES, kept
 * MONITORING_RETENTION_DAYS).
 *
 * Every reading is light (statistics views, counts on indexed columns) and
 * runs in its own short transaction with a statement timeout, so monitoring
 * can never hold up financial work. A reading that fails is reported as
 * unknown, never as zero. Nothing here returns a person's data: counts,
 * sizes and timings only.
 */
import {
  type ApplicationReadings,
  type ApplicationSample,
  type DatabaseReadings,
  HTTP_WINDOW_MINUTES,
  type HttpReadings,
  type JobsReadings,
  combineWindows,
  MONITORING_RETENTION_DAYS,
  MONITORING_SAMPLE_MINUTES,
  LONG_QUERY_SECONDS,
  type MonitoringThresholds,
  type MonitoringThresholdsUpdate,
  type SecurityReadings,
  mergeThresholds,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import type { RequestMetrics } from '../lib/request-metrics';
import { logSecurityEvent } from '../lib/security-log';

/** Statistics queries never wait long: a slow catalog read must not tie up a connection. */
const READ_TIMEOUT = "SET LOCAL statement_timeout = '3s'";

/** Run light reads in one short transaction with a timeout; null (unknown) when anything fails. */
async function guarded<T>(db: Database, fn: (q: Queryable) => Promise<T>): Promise<T | null> {
  try {
    return await db.transaction(async (q) => {
      await q.query(READ_TIMEOUT);
      return fn(q);
    });
  } catch {
    return null;
  }
}

/**
 * One reading; null when this particular view isn't available (the embedded database lacks some).
 * Inside a savepoint, so a failed read doesn't abort the transaction the other reads share.
 */
async function optional<T>(q: Queryable, fn: () => Promise<T>): Promise<T | null> {
  await q.query('SAVEPOINT monitoring_read');
  try {
    const value = await fn();
    await q.query('RELEASE SAVEPOINT monitoring_read');
    return value;
  } catch {
    await q.query('ROLLBACK TO SAVEPOINT monitoring_read');
    return null;
  }
}

// ---------------------------------------------------------------- thresholds

export async function readThresholds(q: Queryable): Promise<MonitoringThresholds> {
  try {
    const { rows } = await q.query<{ thresholds: unknown }>('SELECT thresholds FROM monitoring_settings WHERE id');
    return mergeThresholds(rows[0]?.thresholds);
  } catch {
    return mergeThresholds(null);
  }
}

/** Change some thresholds (validated by the route's schema); logged in the security log without values. */
export async function updateThresholds(db: Database, actor: { userId: number; client?: string }, input: MonitoringThresholdsUpdate): Promise<MonitoringThresholds> {
  return db.transaction(async (tx) => {
    const current = await readThresholds(tx);
    const next = { ...current, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as MonitoringThresholds;
    await tx.query('UPDATE monitoring_settings SET thresholds = $1::jsonb, updated_by = $2 WHERE id', [JSON.stringify(next), actor.userId]);
    await logSecurityEvent(tx, { kind: 'admin_monitoring_change', userId: actor.userId, client: actor.client, detail: { keys: Object.keys(input).filter((k) => input[k as keyof typeof input]) } });
    return mergeThresholds(next);
  });
}

// ---------------------------------------------------------------- database

interface DatabaseCounters {
  sizeBytes: number | null;
  deadlocks: number | null;
  xactCommit: number | null;
  xactRollback: number | null;
  blksHit: number | null;
  blksRead: number | null;
}

async function databaseCounters(q: Queryable): Promise<DatabaseCounters> {
  const size = await optional(q, async () => Number((await q.query<{ s: string }>('SELECT pg_database_size(current_database())::text AS s')).rows[0]!.s));
  const stat = await optional(
    q,
    async () =>
      (
        await q.query<{ deadlocks: string; xact_commit: string; xact_rollback: string; blks_hit: string; blks_read: string }>(
          `SELECT deadlocks::text, xact_commit::text, xact_rollback::text, blks_hit::text, blks_read::text
             FROM pg_stat_database WHERE datname = current_database()`,
        )
      ).rows[0] ?? null,
  );
  const n = (v: string | undefined) => (v === undefined ? null : Number(v));
  return { sizeBytes: size, deadlocks: n(stat?.deadlocks), xactCommit: n(stat?.xact_commit), xactRollback: n(stat?.xact_rollback), blksHit: n(stat?.blks_hit), blksRead: n(stat?.blks_read) };
}

async function connections(q: Queryable): Promise<DatabaseReadings['connections']> {
  // Sessions of other logins show no state to the app's login (no pg_read_all_stats): they count in the
  // total, and only this login's own sessions are split by state.
  const { rows } = await q.query<{ total: number; active: number; idle: number; idle_tx: number; max: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE state = 'active')::int AS active,
            count(*) FILTER (WHERE state = 'idle')::int AS idle,
            count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS idle_tx,
            (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max
       FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend'`,
  );
  const r = rows[0];
  return r && r.max > 0 ? { total: r.total, active: r.active, idle: r.idle, idleInTransaction: r.idle_tx, max: r.max } : null;
}

/** The database's readings now, with the 24-hour deltas against the stored samples. */
export async function databaseReadings(db: Database, migrationsPending: string[], now = new Date()): Promise<DatabaseReadings> {
  const checkedAt = now.toISOString();
  const started = performance.now();
  const live = await guarded(db, async (q) => {
    await q.query('SELECT 1');
    const latencyMs = Number((performance.now() - started).toFixed(1));
    const counters = await databaseCounters(q);
    const conn = await optional(q, () => connections(q));
    const longQueries = await optional(
      q,
      async () =>
        (
          await q.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()
                AND now() - query_start > make_interval(secs => $1)`,
            [LONG_QUERY_SECONDS],
          )
        ).rows[0]!.n,
    );
    // The newest sample at least 24 hours old: what the counters were a day ago.
    const before = await optional(
      q,
      async () =>
        (await q.query<{ data: DatabaseCounters; taken_at: Date }>(`SELECT data, taken_at FROM monitoring_samples WHERE kind = 'database' AND taken_at <= now() - interval '24 hours' ORDER BY taken_at DESC LIMIT 1`)).rows[0] ?? null,
    );
    return { latencyMs, counters, conn, longQueries, before };
  });
  if (!live) {
    return {
      checkedAt,
      reachable: false,
      latencyMs: null,
      sizeBytes: null,
      sizeBytesBefore: null,
      sizeBeforeAt: null,
      connections: null,
      longQueries: null,
      cacheHitPct: null,
      deadlocks24h: null,
      deadlocksSince: null,
      pool: db.poolStats?.() ?? null,
      migrationsPending,
    };
  }
  const c = live.counters;
  const b = live.before;
  const hits = c.blksHit !== null && c.blksRead !== null && c.blksHit + c.blksRead > 0 ? Number(((c.blksHit / (c.blksHit + c.blksRead)) * 100).toFixed(2)) : null;
  // A counter lower than a day ago means the statistics were reset: no honest delta.
  const deadlocks = b && c.deadlocks !== null && b.data.deadlocks !== null && c.deadlocks >= b.data.deadlocks ? c.deadlocks - b.data.deadlocks : null;
  return {
    checkedAt,
    reachable: true,
    latencyMs: live.latencyMs,
    sizeBytes: c.sizeBytes,
    sizeBytesBefore: b?.data.sizeBytes ?? null,
    sizeBeforeAt: b ? new Date(b.taken_at).toISOString() : null,
    connections: live.conn,
    longQueries: live.longQueries,
    cacheHitPct: hits,
    deadlocks24h: deadlocks,
    deadlocksSince: deadlocks === null || !b ? null : new Date(b.taken_at).toISOString(),
    pool: db.poolStats?.() ?? null,
    migrationsPending,
  };
}

// ---------------------------------------------------------------- application and security records

export async function applicationRecords(db: Database): Promise<Pick<ApplicationReadings, 'market' | 'sessions'> | null> {
  return guarded(db, async (q) => {
    const market = (
      await q.query<{ failed: number; runs: number; last: Date | null }>(
        `SELECT count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*)::int AS runs, max(started_at) AS last
           FROM market_data_runs WHERE started_at > now() - interval '1 day'`,
      )
    ).rows[0]!;
    const sessions = (
      await q.query<{ active: number; online: number }>(
        `SELECT count(*)::int AS active, count(*) FILTER (WHERE last_seen_at > now() - interval '15 minutes')::int AS online FROM sessions WHERE expires_at > now()`,
      )
    ).rows[0]!;
    const users = (
      await q.query<{ d1: number; d7: number }>(
        `SELECT count(*) FILTER (WHERE last_active_at > now() - interval '1 day')::int AS d1,
                count(*) FILTER (WHERE last_active_at > now() - interval '7 days')::int AS d7 FROM users`,
      )
    ).rows[0]!;
    return {
      market: { failed24h: market.failed, runs24h: market.runs, lastRunAt: market.last ? new Date(market.last).toISOString() : null },
      sessions: { active: sessions.active, online15m: sessions.online, usersActive24h: users.d1, usersActive7d: users.d7 },
    };
  });
}

export async function securityReadings(db: Database, now = new Date()): Promise<SecurityReadings | null> {
  const r = await guarded(db, async (q) =>
    (
      await q.query<{ failed: number; limited: number; mcp: number }>(
        `SELECT count(*) FILTER (WHERE kind = 'login_failed')::int AS failed,
                count(*) FILTER (WHERE kind = 'rate_limited')::int AS limited,
                count(*) FILTER (WHERE kind = 'mcp_auth_failed')::int AS mcp
           FROM security_events WHERE created_at > now() - interval '1 day'`,
      )
    ).rows[0]!,
  );
  return r ? { checkedAt: now.toISOString(), failedLogins24h: r.failed, rateLimited24h: r.limited, mcpAuthFailed24h: r.mcp } : null;
}

// ---------------------------------------------------------------- history samples

/** Store the database counters now and drop samples past the retention. Never throws. */
export async function recordDatabaseSample(db: Database): Promise<boolean> {
  const ok = await guarded(db, async (q) => {
    const c = await databaseCounters(q);
    const conn = await optional(q, () => connections(q));
    await q.query(`INSERT INTO monitoring_samples (kind, data) VALUES ('database', $1::jsonb)`, [JSON.stringify({ ...c, connections: conn })]);
    await q.query(`DELETE FROM monitoring_samples WHERE taken_at < now() - make_interval(days => $1)`, [MONITORING_RETENTION_DAYS]);
    return true;
  });
  return ok === true;
}

/**
 * Store the request metrics of the window that just ended (kind 'application'). The window ends either way: a
 * sample that could not be stored is lost, never counted twice. Never throws.
 */
export async function recordApplicationSample(db: Database, metrics: RequestMetrics): Promise<boolean> {
  const sample = metrics.take();
  const ok = await guarded(db, async (q) => {
    await q.query(`INSERT INTO monitoring_samples (kind, data) VALUES ('application', $1::jsonb)`, [JSON.stringify(sample)]);
    return true;
  });
  return ok === true;
}

/**
 * Samples every MONITORING_SAMPLE_MINUTES (long-running server only): the database counters and, when given, the
 * request metrics. Timers don't keep the process alive; stop() cancels the next sample.
 */
export function startMonitoringSampler(db: Database, opts: { intervalMs?: number; firstDelayMs?: number; onError?: () => void; requestMetrics?: RequestMetrics } = {}): { stop: () => void } {
  const interval = opts.intervalMs ?? MONITORING_SAMPLE_MINUTES * 60_000;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = async () => {
    timer = null;
    if (!(await recordDatabaseSample(db))) opts.onError?.();
    if (opts.requestMetrics && !(await recordApplicationSample(db, opts.requestMetrics))) opts.onError?.();
    if (!stopped) schedule(interval);
  };
  const schedule = (ms: number) => {
    timer = setTimeout(() => void run(), ms);
    timer.unref?.();
  };
  schedule(opts.firstDelayMs ?? 60_000);
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

// ---------------------------------------------------------------- request metrics and background jobs

/**
 * The request figures of the last HTTP_WINDOW_MINUTES: the stored samples of that hour (the per-route detail left
 * out) plus the current, not yet stored window. null when the API does not measure requests (serverless).
 */
export async function httpReadings(db: Database, metrics: RequestMetrics | undefined, now = new Date()): Promise<HttpReadings | null> {
  if (!metrics) return null;
  const rows =
    (await guarded(db, async (q) =>
      (
        await q.query<{ data: Partial<ApplicationSample> }>(
          `SELECT data - 'routes' AS data FROM monitoring_samples
            WHERE kind = 'application' AND taken_at > $1::timestamptz - make_interval(mins => $2) ORDER BY taken_at`,
          [now.toISOString(), HTTP_WINDOW_MINUTES],
        )
      ).rows.map((r) => r.data),
    )) ?? [];
  const current = metrics.peek();
  const windows = [...rows, current];
  // The figures cover from the oldest window's start (at most an hour ago) to now.
  const starts = windows.map((w) => (w.from ? new Date(w.from).getTime() : NaN)).filter(Number.isFinite);
  const from = Math.max(now.getTime() - HTTP_WINDOW_MINUTES * 60_000, Math.min(...starts));
  return combineWindows(windows, Math.max(1, (now.getTime() - from) / 60_000), now.toISOString());
}

/** Background work in the API's own records: the news refresh, the history samples, the market-data providers. */
export async function jobsReadings(db: Database, now = new Date()): Promise<JobsReadings | null> {
  return guarded(db, async (q) => {
    const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
    const news = await optional(q, async () => {
      const r = (
        await q.query<{ last_at: Date | null; last_status: string | null; last_ok: Date | null; runs: number; failed: number }>(
          `SELECT (SELECT finished_at FROM market_data_runs WHERE kind = 'news' ORDER BY finished_at DESC LIMIT 1) AS last_at,
                  (SELECT status FROM market_data_runs WHERE kind = 'news' ORDER BY finished_at DESC LIMIT 1) AS last_status,
                  (SELECT max(finished_at) FROM market_data_runs WHERE kind = 'news' AND status IN ('ok', 'partial')) AS last_ok,
                  count(*)::int AS runs, count(*) FILTER (WHERE status = 'failed')::int AS failed
             FROM market_data_runs WHERE kind = 'news' AND finished_at > now() - interval '1 day'`,
        )
      ).rows[0]!;
      return { lastRunAt: iso(r.last_at), lastOkAt: iso(r.last_ok), lastStatus: r.last_status, runs24h: r.runs, failed24h: r.failed };
    });
    const samples = await optional(q, async () => {
      const r = (
        await q.query<{ db: Date | null; app: Date | null }>(
          `SELECT (SELECT max(taken_at) FROM monitoring_samples WHERE kind = 'database') AS db,
                  (SELECT max(taken_at) FROM monitoring_samples WHERE kind = 'application') AS app`,
        )
      ).rows[0]!;
      return { database: iso(r.db), application: iso(r.app) };
    });
    const providers = await optional(q, async () =>
      (
        await q.query<{ provider: string; kind: string; status: string; at: Date }>(
          `SELECT DISTINCT ON (provider, kind) provider, kind, status, finished_at AS at
             FROM market_data_runs WHERE finished_at > now() - interval '7 days' ORDER BY provider, kind, finished_at DESC LIMIT 30`,
        )
      ).rows.map((r) => ({ provider: r.provider, kind: r.kind, status: r.status, at: new Date(r.at).toISOString() })),
    );
    return { checkedAt: now.toISOString(), news, samples, providers };
  });
}
