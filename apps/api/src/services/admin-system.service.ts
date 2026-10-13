/**
 * Operations for administrators: the record of scheduled-job runs, the
 * system-status view (jobs, delivery queues, configuration, schema) and
 * account access (suspend / reactivate).
 *
 * Like admin.service, these run with the API's own rights and must only be
 * reachable from routes that verified the admin role server-side. Nothing
 * here returns a person's financial records: counts and states only.
 */
import type { AdminAnnouncement, AdminJobRun, AdminSystemStatus, AdminUserStatusInput, JobStepResult } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { migrations } from '../db/migrations';
import { FinancialRuleError } from '@pfm/shared';
import { HttpError } from '../lib/errors';
import { logSecurityEvent } from '../lib/security-log';

// ---------------------------------------------------------------- job runs

type JobRunRow = { id: number; job: string; status: AdminJobRun['status']; steps: Record<string, JobStepResult>; started_at: Date; finished_at: Date | null };

const toJobRun = (r: JobRunRow): AdminJobRun => ({
  id: r.id,
  job: r.job,
  status: r.status,
  steps: r.steps ?? {},
  startedAt: new Date(r.started_at).toISOString(),
  finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
  durationMs: r.finished_at ? new Date(r.finished_at).getTime() - new Date(r.started_at).getTime() : null,
});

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
}

export async function systemStatus(q: Queryable, env: SystemEnv): Promise<AdminSystemStatus> {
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
  return {
    generatedAt: new Date().toISOString(),
    environment: env.production ? 'production' : 'development',
    daily: {
      scheduled: env.cronConfigured,
      lastRun: runs[0] ? toJobRun(runs[0]) : null,
      lastSuccessAt: success[0]?.at ? new Date(success[0].at).toISOString() : null,
      recent: runs.map(toJobRun),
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
    security24h: security,
  };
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
