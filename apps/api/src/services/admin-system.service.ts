/**
 * Operations for administrators: the record of scheduled-job runs, the
 * system-status view (jobs, delivery queues, configuration, schema, the
 * warnings an administrator should act on) and
 * account access (suspend / reactivate).
 *
 * Like admin.service, these run with the API's own rights and must only be
 * reachable from routes that verified the admin role server-side. Nothing
 * here returns a person's financial records: counts and states only.
 */
import {
  type AdminAnnouncement,
  type AdminJobRun,
  type AdminSystemStatus,
  type AdminUserStatusInput,
  type JobStepResult,
  adminWarnings,
  evaluateMonitoring,
  jobStalled,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { migrations } from '../db/migrations';
import { FinancialRuleError } from '@pfm/shared';
import { HttpError } from '../lib/errors';
import { logSecurityEvent } from '../lib/security-log';
import { readHostMonitor } from './host-monitor.service';
import type { RequestMetrics } from '../lib/request-metrics';
import { applicationRecords, databaseReadings, httpReadings, jobsReadings, readThresholds, securityReadings } from './monitoring.service';

// ---------------------------------------------------------------- job runs

type JobRunRow = { id: number; job: string; status: AdminJobRun['status']; steps: Record<string, JobStepResult>; started_at: Date; finished_at: Date | null };

const toJobRun = (r: JobRunRow, now: Date): AdminJobRun => {
  const startedAt = new Date(r.started_at).toISOString();
  return {
    id: r.id,
    job: r.job,
    status: r.status,
    steps: r.steps ?? {},
    startedAt,
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    durationMs: r.finished_at ? new Date(r.finished_at).getTime() - new Date(r.started_at).getTime() : null,
    stalled: jobStalled({ status: r.status, startedAt }, now),
  };
};

/** Record that a job started; returns the run id. Never throws (a missing log must not stop the job). */
export async function startJobRun(q: Queryable, job: string): Promise<number | null> {
  try {
    const { rows } = await q.query<{ id: number }>('INSERT INTO job_runs (job) VALUES ($1) RETURNING id', [job]);
    return rows[0]!.id;
  } catch {
    return null;
  }
}

/** Close a run: 'failed' when it stopped, otherwise 'partial' if any step failed, else 'ok'. Never throws. */
export async function finishJobRun(q: Queryable, id: number | null, steps: Record<string, JobStepResult>, stopped = false): Promise<void> {
  if (id === null) return;
  const status = stopped ? 'failed' : Object.values(steps).includes('failed') ? 'partial' : 'ok';
  try {
    await q.query('UPDATE job_runs SET status = $2, steps = $3::jsonb, finished_at = now() WHERE id = $1', [id, status, JSON.stringify(steps)]);
  } catch {
    /* the job's own result is what matters */
  }
}

// ---------------------------------------------------------------- system status

export interface SystemEnv {
  production: boolean;
  emailConfigured: boolean;
  mailDailyLimit?: number;
  pushConfigured: boolean;
  aiConfigured: boolean;
  cronConfigured: boolean;
  /** The host's monitoring folder, mounted read-only (MONITOR_DIR); unset: server and backup checks are unknown. */
  monitorDir?: string;
  /** The API's own request metrics (long-running server only; unset: request and error checks are unknown). */
  requestMetrics?: RequestMetrics;
}

/** Live round trip to the database, and its size where the host reports it. */
async function database(q: Queryable): Promise<AdminSystemStatus['database']> {
  const started = performance.now();
  await q.query('SELECT 1');
  const latencyMs = Number((performance.now() - started).toFixed(1));
  try {
    const { rows } = await q.query<{ size: string }>('SELECT pg_database_size(current_database())::text AS size');
    return { latencyMs, sizeBytes: Number(rows[0]!.size) };
  } catch {
    return { latencyMs, sizeBytes: null }; // not available on every PostgreSQL host
  }
}

/** The status without the health model (the admin overview needs only its warnings). */
export type AdminSystemBase = Omit<AdminSystemStatus, 'health' | 'thresholds' | 'deployments' | 'details'>;

export async function systemStatus(q: Queryable, env: SystemEnv): Promise<AdminSystemBase> {
  const now = new Date();
  const db = await database(q);
  const { rows: runs } = await q.query<JobRunRow>(`SELECT id, job, status, steps, started_at, finished_at FROM job_runs WHERE job = 'daily' ORDER BY started_at DESC, id DESC LIMIT 10`);
  const { rows: success } = await q.query<{ at: Date | null }>(`SELECT max(finished_at) AS at FROM job_runs WHERE job = 'daily' AND status = 'ok'`);
  const { rows: email } = await q.query<{ pending: number; sending: number; sent24h: number; failed7d: number; skipped7d: number }>(
    `SELECT count(*) FILTER (WHERE email_state = 'pending')::int AS pending,
            count(*) FILTER (WHERE email_state = 'sending')::int AS sending,
            count(*) FILTER (WHERE email_state = 'sent' AND email_at > now() - interval '1 day')::int AS "sent24h",
            count(*) FILTER (WHERE email_state = 'failed' AND email_at > now() - interval '7 days')::int AS "failed7d",
            count(*) FILTER (WHERE email_state = 'skipped' AND email_at > now() - interval '7 days')::int AS "skipped7d"
       FROM notifications`,
  );
  const { rows: push } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM push_subscriptions');
  const { rows: applied } = await q.query<{ id: string }>('SELECT id FROM schema_migrations ORDER BY id');
  const appliedIds = new Set(applied.map((r) => r.id));
  const { rows: security } = await q.query<{ kind: string; count: number }>(
    `SELECT kind, count(*)::int AS count FROM security_events WHERE created_at > now() - interval '1 day' GROUP BY kind ORDER BY count DESC, kind`,
  );
  const { rows: market } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM market_data_runs WHERE status = 'failed' AND finished_at > now() - interval '1 day'`);
  const recent = runs.map((r) => toJobRun(r, now));
  const status: Omit<AdminSystemBase, 'warnings' | 'generatedAt'> = {
    environment: env.production ? 'production' : 'development',
    daily: {
      scheduled: env.cronConfigured,
      lastRun: recent[0] ?? null,
      lastSuccessAt: success[0]?.at ? new Date(success[0].at).toISOString() : null,
      recent,
    },
    email: { configured: env.emailConfigured, dailyLimit: env.mailDailyLimit ?? null, ...email[0]! },
    push: { configured: env.pushConfigured, subscriptions: push[0]!.n },
    ai: { configured: env.aiConfigured },
    migrations: {
      applied: appliedIds.size,
      known: migrations.length,
      latest: applied.length ? applied[applied.length - 1]!.id : null,
      pending: migrations.map((m) => m.id).filter((id) => !appliedIds.has(id)),
    },
    database: db,
    market: { failed24h: market[0]!.n },
    security24h: security,
  };
  return { generatedAt: now.toISOString(), ...status, warnings: adminWarnings(status, now) };
}

/** When this API process started (its uptime on the status page). */
const STARTED_AT = new Date();
/** The full status is kept this long in production, so auto-refresh never adds database work. */
export const SYSTEM_STATUS_CACHE_MS = 15_000;
let cached: { at: number; value: AdminSystemStatus } | null = null;
/** Forget the cached status (after the thresholds change). */
export const clearSystemStatusCache = () => {
  cached = null;
};

/**
 * The status page: the operational status above plus the health of every part
 * (infrastructure, database, application performance, errors, security, backups, deployments, background
 * jobs), each check with its state, the
 * time of its reading and how fresh it is, against the thresholds in force.
 */
export async function systemStatusWithHealth(db: Database, env: SystemEnv, now = new Date()): Promise<AdminSystemStatus> {
  if (env.production && cached && now.getTime() - cached.at < SYSTEM_STATUS_CACHE_MS) return cached.value;
  const base = await systemStatus(db, env);
  const thresholds = await readThresholds(db);
  const [database, records, security, host, http, jobs] = await Promise.all([
    databaseReadings(db, base.migrations.pending, now),
    applicationRecords(db),
    securityReadings(db, now),
    readHostMonitor(env.monitorDir, now),
    httpReadings(db, env.requestMetrics, now),
    jobsReadings(db, now),
  ]);
  const checkedAt = now.toISOString();
  const last = base.daily.lastRun;
  const health = evaluateMonitoring(
    {
      database,
      application: {
        checkedAt,
        uptimeSeconds: Math.floor((now.getTime() - STARTED_AT.getTime()) / 1000),
        startedAt: STARTED_AT.toISOString(),
        daily: { scheduled: base.daily.scheduled, lastRunAt: last?.startedAt ?? null, lastStatus: last?.status ?? null, stalled: last?.stalled ?? false, lastSuccessAt: base.daily.lastSuccessAt },
        market: records?.market ?? null,
        // Records that could not be read stay null (unknown), never zero.
        email: { configured: base.email.configured, dailyLimit: base.email.dailyLimit, failed7d: base.email.failed7d, pending: base.email.pending, production: env.production },
        sessions: records?.sessions ?? null,
        http,
        jobs,
      },
      security,
      host: host.files,
      deployments: host.deployments,
    },
    thresholds,
    now,
  );
  const f = host.files;
  const details = {
    containers: f.root?.containers ?? null,
    network: f.server?.network ?? null,
    diskIo: f.server?.diskIo ?? null,
    os: f.server?.os ?? null,
    docker: f.root?.docker ?? null,
    timers: f.root?.timers ?? null,
    providers: jobs?.providers ?? null,
    http,
  };
  const value: AdminSystemStatus = { ...base, health, thresholds, deployments: host.deployments, details };
  if (env.production) cached = { at: now.getTime(), value };
  return value;
}

// ---------------------------------------------------------------- account access

/**
 * Suspend or reactivate an account. A suspended account can't sign in and
 * every session it has ends now (sessions are also refused per request).
 * An administrator can't change their own status or another administrator's
 * (that would let one admin lock the others out). Logged in security_events.
 */
export async function setUserStatus(db: Database, actor: { userId: number; client?: string }, targetId: number, input: AdminUserStatusInput): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ role: string; status: string }>('SELECT role, status FROM users WHERE id = $1 FOR UPDATE', [targetId]);
    const target = rows[0];
    if (!target) throw new HttpError(404, 'NOT_FOUND', 'المستخدم غير موجود');
    if (targetId === actor.userId) throw new FinancialRuleError('INVALID_STATE', 'لا يمكنك تغيير حالة حسابك أنت');
    if (target.role === 'admin') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن إيقاف حساب مسؤول آخر من لوحة الإدارة');
    if (target.status === input.status) return;
    await tx.query('UPDATE users SET status = $2 WHERE id = $1', [targetId, input.status]);
    let sessionsEnded = 0;
    if (input.status === 'suspended') {
      const { rows: ended } = await tx.query<{ n: number }>('WITH d AS (DELETE FROM sessions WHERE user_id = $1 RETURNING 1) SELECT count(*)::int AS n FROM d', [targetId]);
      sessionsEnded = ended[0]!.n;
      await tx.query('DELETE FROM device_tokens WHERE user_id = $1', [targetId]);
      await tx.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [targetId]);
    }
    await logSecurityEvent(tx, {
      kind: input.status === 'suspended' ? 'admin_user_suspended' : 'admin_user_reactivated',
      userId: actor.userId,
      client: actor.client,
      detail: { targetUserId: targetId, sessionsEnded },
    });
  });
}

// ---------------------------------------------------------------- announcements

/** The latest announcements with how many accounts received and read each (counts only). */
export async function recentAnnouncements(q: Queryable, limit = 20): Promise<AdminAnnouncement[]> {
  const { rows } = await q.query<{ id: number; kind: AdminAnnouncement['kind']; title: string; message: string; action_url: string | null; created_at: Date; email: string | null; delivered: number; read: number }>(
    `SELECT a.id, a.kind, a.title, a.message, a.action_url, a.created_at, u.email,
            (SELECT count(*)::int FROM notifications n WHERE n.announcement_id = a.id) AS delivered,
            (SELECT count(*)::int FROM notifications n WHERE n.announcement_id = a.id AND n.read_at IS NOT NULL) AS read
       FROM announcements a LEFT JOIN users u ON u.id = a.created_by
      ORDER BY a.created_at DESC, a.id DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    message: r.message,
    actionUrl: r.action_url,
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.email,
    delivered: r.delivered,
    read: r.read,
  }));
}
