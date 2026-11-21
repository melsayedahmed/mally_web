/**
 * What needs an administrator's attention, from recorded facts only. One rule
 * for the admin overview and the system page (the API computes it; the web
 * only words it).
 */
import type { AdminSystemStatus, AdminWarning } from '../types/admin';

/** The daily job runs once a day; a success older than this is overdue (a day plus slack for the scheduler). */
export const DAILY_JOB_OVERDUE_HOURS = 26;
/** A run still "running" after this long never finished (the serverless function was stopped). */
export const JOB_STALLED_MINUTES = 15;

const SEVERITY_ORDER: Record<AdminWarning['severity'], number> = { critical: 0, warning: 1 };

export const jobStalled = (run: { status: string; startedAt: string }, now: Date): boolean =>
  run.status === 'running' && now.getTime() - new Date(run.startedAt).getTime() > JOB_STALLED_MINUTES * 60_000;

export function adminWarnings(s: Omit<AdminSystemStatus, 'warnings' | 'generatedAt' | 'health' | 'thresholds' | 'deployments' | 'details'>, now: Date): AdminWarning[] {
  const out: AdminWarning[] = [];
  if (s.migrations.pending.length) out.push({ code: 'migrations_pending', severity: 'critical', ids: s.migrations.pending });

  const last = s.daily.lastRun;
  if (!s.daily.scheduled) {
    out.push({ code: 'daily_not_scheduled', severity: 'warning' });
  } else {
    // How the last run ended…
    if (last && jobStalled(last, now)) out.push({ code: 'daily_stalled', severity: 'critical', startedAt: last.startedAt });
    else if (last?.status === 'failed') out.push({ code: 'daily_failed', severity: 'critical', at: last.startedAt });
    else if (last?.status === 'partial') {
      const steps = Object.entries(last.steps).filter(([, v]) => v === 'failed').map(([k]) => k);
      out.push({ code: 'daily_partial', severity: 'warning', at: last.startedAt, steps });
    }
    // …and whether the scheduler still calls it (no run at all, or none for more than a day).
    if (!last || now.getTime() - new Date(last.startedAt).getTime() > DAILY_JOB_OVERDUE_HOURS * 3_600_000) {
      out.push({ code: 'daily_overdue', severity: 'warning', lastRunAt: last?.startedAt ?? null });
    }
  }

  if (s.environment === 'production' && !s.email.configured) out.push({ code: 'email_not_configured', severity: 'warning' });
  if (s.email.failed7d > 0) out.push({ code: 'email_failed', severity: 'warning', count: s.email.failed7d });
  if (s.market.failed24h > 0) out.push({ code: 'market_sync_failed', severity: 'warning', count: s.market.failed24h });

  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
