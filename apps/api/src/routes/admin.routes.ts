/**
 * Admin API. Every route here is declared `admin: true`: the authentication
 * hook (app.ts) rejects the request with 403 unless the session's account has
 * role 'admin' in the database. The role is read per request, never taken
 * from the client.
 *
 * Platform-wide aggregates are short-lived cached per server instance, so a
 * busy dashboard doesn't re-run them on every refresh.
 */
import { timingSafeEqual } from 'node:crypto';
import { logSecurityEvent } from '../lib/security-log';
import { type AdminRange, HISTORY_RANGES, type HistoryRange, type JobStepResult, adminUserStatusSchema, announcementSchema, monitoringThresholdsUpdateSchema, today, ADMIN_MIN_CONTRIBUTORS } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as admin from '../services/admin.service';
import { type AiUsageSettings, adminUsage as aiUsage } from '../services/ai.service';
import { clearSystemStatusCache, finishJobRun, recentAnnouncements, setUserStatus, startJobRun, systemStatusWithHealth } from '../services/admin-system.service';
import { readThresholds, updateThresholds } from '../services/monitoring.service';
import { monitoringHistory } from '../services/monitoring-history.service';
import type { RequestMetrics } from '../lib/request-metrics';
import * as notifications from '../services/notifications.service';
import { pushNewNotifications, pushToUser } from '../services/push.service';
import { wakeAllDevices, wakeUserDevices } from '../services/mobile-push.service';
import type { FcmConfig } from '../lib/fcm';
import { deliverEmails } from '../services/email-delivery.service';
import type { Mailer } from '../lib/mailer';
import { processAllDue } from '../services/recurring.service';
import type { VapidConfig } from '../lib/web-push';
import { creditCardReminders } from '../services/credit-card.service';
import { dailyExpenseReminders, generateReminders, streakReminders } from '../services/reminders.service';
import { refreshFxRates } from '../market-data/fx-rates';
import { refreshMetalPrices } from '../market-data/metal-prices';
import { HISTORY_PER_FETCH, backfillStockHistory, refreshStockPrices } from '../market-data/stock-prices';
import { syncAllHolders } from '../services/stock-auto-prices.service';
import { plannedReminders } from '../services/planned-reminders.service';
import { dailyInsightsForAll } from '../services/insights.service';
import { finalizeLeagues, gamificationStats } from '../gamification/platform';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { refreshSourceNews } from '../market-data/news-refresh';
import { createPoliteHttp } from '../market-data/polite-http';
import { refreshMarketData } from '../market-data/refresh';
import { evaluateAllConcentration } from '../services/investment-planning.service';
import { evaluateAllDecisions } from '../services/investment-decisions.service';
import { evaluateAllAlerts } from '../services/investments.service';

export interface AdminRouteDeps {
  db: Database;
  emailConfigured: boolean;
  /** Sends notification emails (daily job, announcements); absent = no notification emails. */
  mailer?: Mailer;
  /** Public web origin for links in emails. */
  appUrl?: string;
  /** Notification emails per 24 hours (MAIL_DAILY_LIMIT). */
  mailDailyLimit?: number;
  aiConfigured?: boolean;
  /** The assistant's settings shown with its usage (null when it is off). */
  ai?: AiUsageSettings | null;
  vapid?: VapidConfig | null;
  fcm?: FcmConfig | null;
  production: boolean;
  /** Bearer secret Vercel Cron sends to the daily snapshot endpoint (CRON_SECRET). */
  cronSecret?: string;
  /** The host's monitoring folder (read-only), see services/host-monitor.service.ts. */
  monitorDir?: string;
  /** The API's own request metrics (long-running server only). */
  requestMetrics?: RequestMetrics;
  /** EGX market data refreshed by the daily job (only when a provider is active). */
  marketData?: MarketData;
  /** Cache lifetime for aggregates (ms); tests use 0. */
  cacheMs?: number;
  /** Privacy threshold for platform money totals. */
  minContributors?: number;
}

const securityEventsQuery = z.object({
  kind: z.string().regex(/^[a-z_]{1,40}$/).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const ADMIN = { config: { tenant: false, admin: true } } as const;

const rangeQuery = z.object({ range: z.enum(['7d', '30d', '90d', '1y']).default('30d') });
const activityQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  views: z.enum(['true', 'false']).default('false'),
});
const usersQuery = z.object({
  search: z.string().max(100).optional(),
  role: z.enum(['user', 'admin']).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  plan: z.enum(['free', 'trial', 'pro', 'premium']).optional(),
  activity: z.enum(['active', 'inactive']).optional(),
  sort: z.enum(['newest', 'oldest', 'last_active']).default('newest'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});
const idParam = z.object({ id: z.coerce.number().int().positive() });

function cache(ttlMs: number) {
  const store = new Map<string, { at: number; value: Promise<unknown> }>();
  return <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const hit = store.get(key);
    if (ttlMs > 0 && hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
    const value = load();
    store.set(key, { at: Date.now(), value });
    value.catch(() => store.delete(key));
    return value;
  };
}

export function adminRoutes(
  app: FastifyInstance,
  {
    db,
    emailConfigured,
    mailer,
    appUrl = 'http://localhost:5173',
    mailDailyLimit,
    aiConfigured = false,
    ai = null,
    vapid = null,
    fcm = null,
    production,
    cronSecret,
    monitorDir,
    requestMetrics,
    marketData = NO_MARKET_DATA,
    cacheMs = 30_000,
    minContributors = ADMIN_MIN_CONTRIBUTORS,
  }: AdminRouteDeps,
) {
  const cached = cache(cacheMs);
  /** Pending notification emails for every account (bounded by time and the daily cap; the rest waits for the next run). */
  const sendEmails = (req: FastifyRequest, limit: number) => {
    if (!mailer) return Promise.resolve(null);
    const onError = (err: unknown) => req.log.error({ err }, 'Notification email failed');
    return deliverEmails(db, mailer, appUrl, { limit, dailyLimit: mailDailyLimit, onError }).catch((err: unknown) => {
      onError(err);
      return null;
    });
  };

  /** What the system page and the overview's warnings are computed from (configuration flags only, never values). */
  const systemEnv = {
    production,
    emailConfigured,
    mailDailyLimit,
    pushConfigured: vapid !== null,
    aiConfigured,
    cronConfigured: Boolean(cronSecret),
    monitorDir,
    requestMetrics,
  };

  // Money totals are cached (they also keep today's point of the wealth-history chart current);
  // accounts, warnings and admin actions are read on every request, so an action shows at once.
  app.get('/api/admin/overview', ADMIN, async () => {
    const totals = await cached('overview-totals', () => admin.overviewTotals(db, minContributors));
    return { data: await admin.overview(db, systemEnv, totals) };
  });

  app.get('/api/admin/analytics/user-growth', ADMIN, async (req) => {
    const { range } = validate(rangeQuery, req.query);
    return cached(`growth:${range}`, async () => ({ data: await admin.userGrowth(db, range as AdminRange) }));
  });

  app.get('/api/admin/analytics/monthly-activity', ADMIN, async () =>
    cached('monthly', async () => ({ data: await admin.monthlyActivity(db) })),
  );

  app.get('/api/admin/analytics/wealth-history', ADMIN, async (req) => {
    const { range } = validate(rangeQuery, req.query);
    return cached(`wealth:${range}`, async () => ({ data: await admin.wealthHistory(db, range as AdminRange, minContributors) }));
  });

  app.get('/api/admin/analytics/gamification', ADMIN, async () => cached('gamification', async () => ({ data: await gamificationStats(db) })));

  app.get('/api/admin/analytics/features', ADMIN, async () => cached('features', async () => ({ data: await admin.featureUsage(db) })));

  app.get('/api/admin/activity', ADMIN, async (req) => {
    const q = validate(activityQuery, req.query);
    return { data: await admin.recentActivity(db, { before: q.before, limit: q.limit, includeViews: q.views === 'true' }) };
  });

  app.get('/api/admin/users', ADMIN, async (req) => ({ data: await admin.listUsers(db, validate(usersQuery, req.query)) }));

  app.get('/api/admin/users/:id', ADMIN, async (req) => {
    const id = validate(idParam, req.params).id;
    const data = await admin.userDetail(db, id);
    await logSecurityEvent(db, { kind: 'admin_user_viewed', userId: req.auth!.userId, client: req.ip, detail: { targetUserId: id } });
    return { data };
  });

  /** Suspend or reactivate an account (never one's own or another administrator's); returns the updated detail. */
  app.post('/api/admin/users/:id/status', ADMIN, async (req) => {
    const id = validate(idParam, req.params).id;
    await setUserStatus(db, { userId: req.auth!.userId, client: req.ip }, id, validate(adminUserStatusSchema, req.body));
    return { data: await admin.userDetail(db, id) };
  });

  /** Operational status: scheduled-job runs, email / push queues, configuration flags and schema version (counts only, never secrets). */
  app.get('/api/admin/system', ADMIN, async () => ({ data: await systemStatusWithHealth(db, systemEnv) }));
  // The assistant's use: requests against the provider's daily quota and today's questions (counts only).
  app.get('/api/admin/ai-usage', ADMIN, async () => ({ data: await aiUsage(db, ai) }));

  /** The status page's history: the host, the database and the requests over 24 hours, 7 days or 30 days (kept a minute). */
  const historyQuery = z.object({ range: z.enum(HISTORY_RANGES as [HistoryRange, ...HistoryRange[]]).default('24h') }).strict();
  app.get('/api/admin/system/history', ADMIN, async (req) => {
    const { range } = validate(historyQuery, req.query);
    return { data: await monitoringHistory(db, range, { monitorDir, requestMetrics, production }) };
  });

  /** Alert thresholds of the status page: read, and change some (each pair checked; logged without values). */
  app.get('/api/admin/system/thresholds', ADMIN, async () => ({ data: await readThresholds(db) }));
  app.put('/api/admin/system/thresholds', ADMIN, async (req) => {
    const input = validate(monitoringThresholdsUpdateSchema, req.body);
    const data = await updateThresholds(db, { userId: req.auth!.userId, client: req.ip }, input);
    clearSystemStatusCache();
    return { data };
  });

  /** Security log (newest first; pseudonymous — no passwords, tokens or addresses are ever stored). */
  app.get('/api/admin/security-events', ADMIN, async (req) => ({ data: await admin.securityEvents(db, validate(securityEventsQuery, req.query)) }));

  /** System announcements / maintenance / product updates to every account (admins only). */
  app.get('/api/admin/announcements', ADMIN, async () => ({ data: await recentAnnouncements(db) }));
  app.post('/api/admin/announcements', ADMIN, async (req, reply) => {
    const input = validate(announcementSchema, req.body);
    const data = await notifications.announce(db, req.auth!.userId, input);
    await logSecurityEvent(db, { kind: 'admin_announcement', userId: req.auth!.userId, client: req.ip, detail: { kind: input.kind, email: input.email } });
    // A first batch goes out now; the daily job sends the rest.
    const email = input.email ? await sendEmails(req, 100) : null;
    return reply.status(201).send({ data: { ...data, email } });
  });

  // ---------------------------------------------------------------- scheduled jobs (Vercel Cron)

  const cronAuthorized = (header: string | undefined) => {
    const expected = Buffer.from(`Bearer ${cronSecret ?? ''}`);
    const given = Buffer.from(header ?? '');
    return Boolean(cronSecret) && given.length === expected.length && timingSafeEqual(given, expected);
  };
  const notFound = { error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } } as const;

  /**
   * The daily job: today's platform wealth snapshot + every user's reminders.
   * Idempotent (snapshots upsert by day, reminders dedupe), so retries are safe.
   */
  app.get('/api/internal/daily-jobs', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    // Each run is recorded (step names and ok / failed / skipped only) for the admin system page.
    const run = await startJobRun(db, 'daily');
    const steps: Record<string, JobStepResult> = {};
    const step = (name: string, value: unknown, skipped = false) => {
      steps[name] = skipped ? 'skipped' : value === null ? 'failed' : 'ok';
    };
    try {
      await admin.snapshotWealth(db);
      steps.snapshot = 'ok';
      const reminders = await generateReminders(db, today());
      const cardReminders = await creditCardReminders(db, today()).catch((err: unknown) => {
        req.log.error({ err }, 'Credit card reminders failed');
        return null;
      });
      const leagues = await finalizeLeagues(db, today());
      // Stock prices (configured + licensed provider only). A failure keeps the last valid quotes.
      const market = await refreshMarketData(db, marketData).catch((err: unknown) => {
        req.log.error({ err: err instanceof Error ? err.name : 'error' }, 'Market data refresh failed');
        return null;
      });
      // Price alerts against the refreshed quotes (in-app notifications, once per alert).
      const alerts = await evaluateAllAlerts(db, marketData, today(), (userId, err) => req.log.error({ err, userId }, 'Price alerts failed for an account')).catch((err: unknown) => {
        req.log.error({ err }, 'Price alerts failed');
        return null;
      });
      // Concentration of portfolios valued by refreshed quotes (in-app notifications, once per episode).
      const concentration = await evaluateAllConcentration(db, marketData, today(), (userId, err) => req.log.error({ err, userId }, 'Concentration check failed for an account')).catch((err: unknown) => {
        req.log.error({ err }, 'Concentration check failed');
        return null;
      });
      // Decisions of portfolios valued by refreshed quotes (in-app notifications only on a material change, target or stop).
      const decisions = await evaluateAllDecisions(db, marketData, today(), (userId, err) => req.log.error({ err, userId }, 'Decision check failed for an account')).catch((err: unknown) => {
        req.log.error({ err }, 'Decision check failed');
        return null;
      });
      const recurringRun = await processAllDue(db, today(), (userId, err) => req.log.error({ err, userId }, 'Recurring transactions failed for an account'));
      // Each account's net-worth snapshot and smart alerts (after the recurring transactions above, before the push below).
      const insightsRun = await dailyInsightsForAll(db, marketData, today(), (userId, err) => req.log.error({ err, userId }, 'Insights failed for an account')).catch((err: unknown) => {
        req.log.error({ err }, 'Insights failed');
        return null;
      });
      // Reminders that need each account's own figures (asset installments, payday, goals and life events).
      const planned = await plannedReminders(db, marketData, today(), (userId, err) => req.log.error({ err, userId }, 'Planned reminders failed for an account')).catch((err: unknown) => {
        req.log.error({ err }, 'Planned reminders failed');
        return null;
      });
      // Last: wake devices of accounts with new unread notifications (reminders and schedules above included).
      const push = await pushNewNotifications(db, vapid).catch((err: unknown) => {
        req.log.error({ err }, 'Push delivery failed');
        return null;
      });
      const appPush = await wakeAllDevices(db, fcm).catch((err: unknown) => {
        req.log.error({ err }, 'App notification delivery failed');
        return null;
      });
      const email = await sendEmails(req, 1_000);
      steps.reminders = 'ok';
      step('cardReminders', cardReminders);
      steps.leagues = 'ok';
      step('market', market, market !== null && 'skipped' in market);
      step('alerts', alerts);
      step('concentration', concentration);
      step('decisions', decisions);
      step('insights', insightsRun);
      step('planned', planned);
      steps.recurring = 'ok';
      step('push', push, vapid === null);
      step('appPush', appPush, fcm === null);
      step('email', email, !mailer);
      await finishJobRun(db, run, steps);
      return { data: { snapshot: true, reminders, cardReminders, leagues, market, alerts, concentration, recurring: recurringRun, insights: insightsRun, planned, push, appPush, email } };
    } catch (err) {
      await finishJobRun(db, run, steps, true);
      throw err;
    }
  });

  /**
   * The exchange rates (the VPS scheduler calls it at 9:00 and 21:00 Cairo time, and once when it starts): the
   * first good answer of the free rate services becomes today's rates (market-data/fx-rates.ts). Idempotent: a
   * second call the same day replaces that day's rates.
   */
  app.get('/api/internal/fx-rates', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    const run = await startJobRun(db, 'fx_rates');
    try {
      const result = await refreshFxRates(db);
      await finishJobRun(db, run, { fetch: result.source ? 'ok' : 'failed' }, !result.source);
      if (!result.source) req.log.error({ tried: result.tried }, 'No exchange rate source answered');
      return { data: result };
    } catch (err) {
      await finishJobRun(db, run, { fetch: 'failed' }, true);
      throw err;
    }
  });

  /**
   * Gold and silver prices (the VPS scheduler calls it every 6 hours, Cairo time, and once when it starts): the first
   * good answer of the Egyptian gold-price sites becomes this fetch's prices, else the world price moved by the last
   * local gap (market-data/metal-prices.ts). Each call adds one reading per purity.
   */
  app.get('/api/internal/metal-prices', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    const run = await startJobRun(db, 'metal_prices');
    try {
      const result = await refreshMetalPrices(db);
      const steps: Record<string, JobStepResult> = Object.fromEntries(result.metals.map((m) => [m.metal, m.local ? 'ok' : 'failed']));
      await finishJobRun(db, run, steps, result.metals.every((m) => !m.source));
      for (const m of result.metals) if (!m.local) req.log.error({ metal: m.metal, used: m.source, tried: m.tried, world: result.world }, 'No local metal price source answered');
      return { data: result };
    } catch (err) {
      await finishJobRun(db, run, { gold: 'failed', silver: 'failed' }, true);
      throw err;
    }
  });

  /**
   * EGX prices (the VPS scheduler calls it every 15 minutes during the session, after the close, and once when it
   * starts): the first source that answers gives the readings of the moment and the closes, and once a day the list of
   * listed stocks (market-data/stock-prices.ts). Then six months of history for some stocks still without it (all of
   * them with ?history=all, the scheduler's call at start). Then every account holding a listed stock gets its copy,
   * its alerts and decisions are checked, and the devices of accounts with a new notice are woken. Idempotent: a
   * reading or an unchanged close is kept once, and a stock's history is read once.
   */
  app.get('/api/internal/stock-prices', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    const run = await startJobRun(db, 'stock_prices');
    try {
      const result = await refreshStockPrices(db);
      if (!result.source) req.log.error({ tried: result.tried }, 'No stock price source answered');
      const all = (req.query as { history?: string } | undefined)?.history === 'all';
      const history = await backfillStockHistory(db, all ? { limit: 1_000, budgetMs: 4 * 60_000 } : { limit: HISTORY_PER_FETCH, budgetMs: 60_000 }).catch((err: unknown) => (req.log.error({ err }, 'Stock price history failed'), null));
      const holders = await syncAllHolders(db, marketData, today(), (userId, err) => req.log.error({ err, userId }, 'Automatic stock prices failed for an account'));
      let woken = true;
      for (const userId of holders.notified) {
        if (vapid) await pushToUser(db, vapid, userId).catch((err: unknown) => ((woken = false), req.log.error({ err, userId }, 'Push delivery failed')));
        if (fcm) await wakeUserDevices(db, fcm, userId).catch((err: unknown) => ((woken = false), req.log.error({ err, userId }, 'App notification delivery failed')));
      }
      await finishJobRun(db, run, { fetch: result.source ? 'ok' : 'failed', history: history ? 'ok' : 'failed', accounts: holders.failed ? 'failed' : 'ok', push: woken ? 'ok' : 'failed' }, !result.source);
      return { data: { ...result, history, holders: { accounts: holders.accounts, stocks: holders.stocks, notices: holders.notices, failed: holders.failed } } };
    } catch (err) {
      await finishJobRun(db, run, { fetch: 'failed' }, true);
      throw err;
    }
  });

  /**
   * The evening job (the VPS scheduler calls it in the evening, Cairo time): streaks that end tonight unless something
   * is recorded today, then the reminder to accounts that recorded no expense today, then the devices of accounts with
   * new notifications are woken. Idempotent (dedupe keys).
   */
  app.get('/api/internal/evening-jobs', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    const run = await startJobRun(db, 'evening');
    const steps: Record<string, JobStepResult> = {};
    try {
      const streaks = await streakReminders(db, today());
      steps.streaks = 'ok';
      // After the streaks: an account already told its streak ends tonight isn't told the same thing twice.
      const expenses = await dailyExpenseReminders(db, today()).catch((err: unknown) => {
        req.log.error({ err }, 'Expense reminders failed');
        return null;
      });
      steps.expenses = expenses === null ? 'failed' : 'ok';
      const push = await pushNewNotifications(db, vapid).catch((err: unknown) => {
        req.log.error({ err }, 'Push delivery failed');
        return null;
      });
      steps.push = vapid === null ? 'skipped' : push === null ? 'failed' : 'ok';
      const appPush = await wakeAllDevices(db, fcm).catch((err: unknown) => {
        req.log.error({ err }, 'App notification delivery failed');
        return null;
      });
      steps.appPush = fcm === null ? 'skipped' : appPush === null ? 'failed' : 'ok';
      await finishJobRun(db, run, steps);
      return { data: { streaks, expenses, push, appPush } };
    } catch (err) {
      await finishJobRun(db, run, steps, true);
      throw err;
    }
  });

  /**
   * Connected news sources, for a scheduler outside this process (the
   * long-running server refreshes them itself every 20 minutes). Overlapping
   * calls are refused (skipped: running). Writes only market_news and
   * market_data_runs.
   */
  const newsHttp = createPoliteHttp();
  app.get('/api/internal/news-refresh', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    const outcome = await refreshSourceNews(db, marketData.newsSources ?? [], newsHttp);
    return { data: outcome };
  });

  /** Older cron path (wealth snapshot only). */
  app.get('/api/internal/wealth-snapshot', { config: { public: true } }, async (req, reply) => {
    if (!cronAuthorized(req.headers.authorization)) return reply.status(404).send(notFound);
    await admin.snapshotWealth(db);
    return { data: { recorded: true } };
  });
}
