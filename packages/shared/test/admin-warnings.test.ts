/** What needs an administrator's attention: one rule for the overview and the system page. */
import { describe, expect, it } from 'vitest';
import { type AdminJobRun, type AdminSystemStatus, adminWarnings, jobStalled } from '../src';

const NOW = new Date('2026-10-17T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const run = (over: Partial<AdminJobRun> = {}): AdminJobRun => ({
  id: 1,
  job: 'daily',
  status: 'ok',
  steps: { snapshot: 'ok', email: 'ok' },
  startedAt: hoursAgo(2),
  finishedAt: hoursAgo(2),
  durationMs: 1000,
  stalled: false,
  ...over,
});

function status(over: { lastRun?: AdminJobRun | null; scheduled?: boolean; pending?: string[]; production?: boolean; emailConfigured?: boolean; failed7d?: number; marketFailed?: number } = {}): Omit<AdminSystemStatus, 'warnings' | 'generatedAt' | 'health' | 'thresholds' | 'deployments' | 'details'> {
  const lastRun = over.lastRun === undefined ? run() : over.lastRun;
  return {
    environment: over.production ? 'production' : 'development',
    daily: { scheduled: over.scheduled ?? true, lastRun, lastSuccessAt: lastRun?.status === 'ok' ? lastRun.finishedAt : null, recent: lastRun ? [lastRun] : [] },
    email: { configured: over.emailConfigured ?? true, dailyLimit: null, pending: 0, sending: 0, sent24h: 0, failed7d: over.failed7d ?? 0, skipped7d: 0 },
    push: { configured: false, subscriptions: 0 },
    ai: { configured: false },
    migrations: { applied: 53, known: 53 + (over.pending?.length ?? 0), latest: '0053_gold_calculator_formulas', pending: over.pending ?? [] },
    database: { latencyMs: 1, sizeBytes: null },
    market: { failed24h: over.marketFailed ?? 0 },
    security24h: [],
  };
}
const codes = (s: ReturnType<typeof status>) => adminWarnings(s, NOW).map((w) => w.code);

describe('adminWarnings', () => {
  it('a healthy system has nothing to report', () => {
    expect(adminWarnings(status(), NOW)).toEqual([]);
  });

  it('pending migrations are critical and listed first', () => {
    const w = adminWarnings(status({ pending: ['0054_x'], failed7d: 2 }), NOW);
    expect(w[0]).toEqual({ code: 'migrations_pending', severity: 'critical', ids: ['0054_x'] });
    expect(w.map((x) => x.code)).toEqual(['migrations_pending', 'email_failed']);
  });

  it('an unscheduled job is reported once, without judging its runs', () => {
    expect(codes(status({ scheduled: false, lastRun: null }))).toEqual(['daily_not_scheduled']);
    expect(codes(status({ scheduled: false, lastRun: run({ status: 'failed', startedAt: hoursAgo(100) }) }))).toEqual(['daily_not_scheduled']);
  });

  it('never ran, or not for more than 26 hours: overdue with the last run time', () => {
    expect(adminWarnings(status({ lastRun: null }), NOW)).toEqual([{ code: 'daily_overdue', severity: 'warning', lastRunAt: null }]);
    expect(adminWarnings(status({ lastRun: run({ startedAt: hoursAgo(27), finishedAt: hoursAgo(27) }) }), NOW)).toEqual([
      { code: 'daily_overdue', severity: 'warning', lastRunAt: hoursAgo(27) },
    ]);
    expect(codes(status({ lastRun: run({ startedAt: hoursAgo(25.9), finishedAt: hoursAgo(25.9) }) }))).toEqual([]);
  });

  it('how the last run ended: stopped (critical), partial (which steps), or still running', () => {
    expect(adminWarnings(status({ lastRun: run({ status: 'failed' }) }), NOW)).toEqual([{ code: 'daily_failed', severity: 'critical', at: hoursAgo(2) }]);
    expect(adminWarnings(status({ lastRun: run({ status: 'partial', steps: { snapshot: 'ok', email: 'failed', market: 'failed', push: 'skipped' } }) }), NOW)).toEqual([
      { code: 'daily_partial', severity: 'warning', at: hoursAgo(2), steps: ['email', 'market'] },
    ]);
    // Running for 10 minutes: fine. For 16 minutes: it was stopped before recording its end.
    expect(codes(status({ lastRun: run({ status: 'running', startedAt: hoursAgo(10 / 60), finishedAt: null }) }))).toEqual([]);
    expect(codes(status({ lastRun: run({ status: 'running', startedAt: hoursAgo(16 / 60), finishedAt: null }) }))).toEqual(['daily_stalled']);
    // A failed run two days ago, nothing since: both facts are reported.
    expect(codes(status({ lastRun: run({ status: 'failed', startedAt: hoursAgo(48) }) }))).toEqual(['daily_failed', 'daily_overdue']);
  });

  it('email: missing only matters in production; failures always', () => {
    expect(codes(status({ emailConfigured: false }))).toEqual([]);
    expect(codes(status({ emailConfigured: false, production: true }))).toEqual(['email_not_configured']);
    expect(adminWarnings(status({ failed7d: 3 }), NOW)).toEqual([{ code: 'email_failed', severity: 'warning', count: 3 }]);
  });

  it('failed market-data syncs in the last 24 hours', () => {
    expect(adminWarnings(status({ marketFailed: 2 }), NOW)).toEqual([{ code: 'market_sync_failed', severity: 'warning', count: 2 }]);
  });
});

describe('jobStalled', () => {
  it('only a run still "running" after 15 minutes', () => {
    expect(jobStalled({ status: 'running', startedAt: hoursAgo(15.5 / 60) }, NOW)).toBe(true);
    expect(jobStalled({ status: 'running', startedAt: hoursAgo(14 / 60) }, NOW)).toBe(false);
    expect(jobStalled({ status: 'ok', startedAt: hoursAgo(5) }, NOW)).toBe(false);
  });
});
