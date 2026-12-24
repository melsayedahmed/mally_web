import cors from '@fastify/cors';
import Fastify, { type FastifyInstance, type FastifyRequest, type RouteOptions } from 'fastify';
import type { Database } from './db/client';
import { type RequestTransaction, openRequestTransaction, runAsTenant, tenantDb } from './db/tenant';
import { activityFor } from './lib/activity';
import { SESSION_COOKIE, readCookie } from './lib/auth';
import { INTERNAL_ERROR_MESSAGE, errorHandler } from './lib/errors';
import { DEFAULT_RATE_LIMITS, RateLimitError, type RateBucket, type RateLimits, consume } from './lib/rate-limit';
import { type RequestMetrics, safeErrorCode } from './lib/request-metrics';
import { logSecurityEvent } from './lib/security-log';
import { type Mailer, consoleMailer } from './lib/mailer';
import { adminRoutes } from './routes/admin.routes';
import { authRoutes } from './routes/auth.routes';
import { deviceRoutes } from './routes/devices.routes';
import { bearerToken, resolveDevice } from './services/devices.service';
import { workspaceRoutes } from './routes/workspace.routes';
import { insightsRoutes } from './routes/insights.routes';
import { notificationRoutes } from './routes/notifications.routes';
import { onboardingRoutes } from './routes/onboarding.routes';
import { certificateRoutes } from './routes/certificates.routes';
import { assetRoutes } from './routes/assets.routes';
import { uncleMoneyRoutes } from './routes/uncle-money.routes';
import { zakatRoutes } from './routes/zakat.routes';
import { type GamificationEvent, gamificationEventFor } from './gamification/actions';
import { onEvent } from './gamification/engine';
import { gamificationRoutes } from './routes/gamification.routes';
import { recurringRoutes } from './routes/recurring.routes';
import { planningRoutes } from './routes/planning.routes';
import { salaryRoutes } from './routes/salary.routes';
import { creditCardRoutes } from './routes/credit-cards.routes';
import { freelanceRoutes } from './routes/freelance.routes';
import { aiRoutes } from './routes/ai.routes';
import { pushRoutes } from './routes/push.routes';
import type { VapidConfig } from './lib/web-push';
import type { FcmConfig } from './lib/fcm';
import { DEFAULT_AI_LIMITS } from './services/ai.service';
import type { AiProvider } from './ai/provider';
import { goldRoutes } from './routes/gold.routes';
import { updatesRoutes } from './routes/updates.routes';
import { appBannersRoutes } from './routes/app-banners.routes';
import { smsTemplatesRoutes } from './routes/sms-templates.routes';
import { billingRoutes } from './routes/billing.routes';
import { referralRoutes } from './routes/referrals.routes';
import { adminSupportRoutes } from './routes/admin-support.routes';
import { investmentActionRoutes } from './routes/investment-actions.routes';
import { investmentCloudRoutes } from './routes/investment-clouds.routes';
import { investmentRewardsRoutes } from './routes/investment-rewards.routes';
import { investmentSubscriptionRoutes } from './routes/investment-subscriptions.routes';
import { adminMarketRoutes } from './routes/admin-market.routes';
import { investmentInsightsRoutes } from './routes/investment-insights.routes';
import { investmentIntelligenceRoutes } from './routes/investment-intelligence.routes';
import { strategyLabRoutes } from './routes/strategy-lab.routes';
import { investmentPlanningRoutes } from './routes/investment-planning.routes';
import { investmentRoutes } from './routes/investments.routes';
import { marketDataRoutes } from './routes/market-data.routes';
import { thndrRoutes } from './routes/thndr.routes';
import { type MarketData, NO_MARKET_DATA } from './market-data/provider';
import { exchangeRateRoutes } from './routes/exchange-rates.routes';
import { mcpRoutes } from './routes/mcp.routes';
import { importExportRoutes } from './routes/import-export.routes';
import { incomeExpenseRoutes } from './routes/income-expense.routes';
import { referenceRoutes } from './routes/reference.routes';
import { reportRoutes } from './routes/reports.routes';
import { settlementRoutes } from './routes/settlements.routes';
import { transactionRoutes } from './routes/transactions.routes';
import { transferRoutes } from './routes/transfers.routes';
import { type ResolvedSession, resolveSession } from './services/auth.service';
import { withReadMemo, withoutReadMemo } from './lib/read-memo';
import { withDisplay } from './lib/display';
import { type PrivacyFacts, today } from '@pfm/shared';
import { checkBudgetThresholds } from './services/budget-alerts.service';
import { pushToUser } from './services/push.service';
import { wakeUserDevices } from './services/mobile-push.service';
import { MFA_STEP_UP_SECONDS, isEnabled as isMfaEnabled } from './services/mfa.service';
import type { UserCache } from './lib/user-cache';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user and role, from the server-side session and users table (never from client input). */
    auth?: ResolvedSession & { deviceId?: number };
    /** The request's data transaction (committed or rolled back when the response is sent). */
    tenantTxn?: RequestTransaction<unknown>;
    /**
     * Data routes whose write is done before a long read-only part (e.g. a price update, then the
     * portfolio's figures): commit the write now, with everything saved at commit as usual (feature
     * usage, gamification, budget thresholds), so its locks are held for the write only. Use through
     * `commitNow` / `afterCommit` (lib/early-commit).
     */
    commitEarly?: () => Promise<void>;
    /** After `commitEarly`: run `fn` as the signed-in user in a transaction of its own. */
    runAfterCommit?: <T>(fn: () => Promise<T>) => Promise<T>;
    /** A budget threshold notice was created by this request (its devices are woken once it is saved). */
    budgetNoticed?: boolean;
    /** The error the error handler answered (a safe code only), for the request metrics. */
    monitoringErrorCode?: string;
    /** Keeps this request's cached answer (lib/cached-read.ts), run once its transaction has committed. */
    cacheStore?: () => void;
    /** A GET whose saved activity changed the account's records (gamification): its cached answers are retired. */
    changedRecords?: boolean;
  }
  interface FastifyInstance {
    /**
     * How each route reaches the database (for the request-scope inventory test): 'tenant' routes run as
     * pfm_app under row-level security; 'public', 'account', 'device' and 'admin' use the API's own rights.
     */
    routeScopes: { method: string; url: string; scope: 'tenant' | 'public' | 'account' | 'device' | 'admin' }[];
    /** The per-account answer cache (long-running server only; null: every read is computed). */
    userCache: UserCache | null;
  }
  interface FastifyContextConfig {
    /** Reachable without signing in. */
    public?: boolean;
    /** false: signed-in route that works on the account itself rather than inside the user's data scope. */
    tenant?: boolean;
    /** Platform administrators only (role checked in the database on every request). */
    admin?: boolean;
    /**
     * Linked-device route (the home-screen widget): authenticated by the device's own token
     * (Authorization: Bearer) instead of the session cookie. Device tokens work nowhere else.
     */
    device?: boolean;
    /**
     * Authenticated by a bearer token or OAuth parameters only (the MCP server and its OAuth endpoints):
     * no cookie is read, so the browser cross-site check does not apply — non-browser clients send no Origin.
     */
    bearer?: boolean;
    /** Rate-limited: per signed-in user, or per client address on public routes. */
    rateLimit?: RateBucket | readonly RateBucket[];
  }
}

export interface BuildAppOptions {
  db: Database;
  logger?: boolean | { level: string };
  corsOrigin?: string | boolean;
  /** Host names (without port) the API answers to. Anything else gets 403. "*" allows any host. */
  allowedHosts?: readonly string[];
  /** Trust X-Forwarded-For for the client address (behind a known proxy such as Vercel's). */
  trustProxy?: boolean;
  /** Send session cookies over HTTPS only (production). */
  secureCookies?: boolean;
  mailer?: Mailer;
  /** Public web origin used in password-reset links. */
  appUrl?: string;
  /** Pause after a failed sign-in (ms); tests set 0. */
  failureDelayMs?: number;
  /** Whether outgoing email is configured (shown on the admin health card). */
  emailConfigured?: boolean;
  /** Notification emails per 24 hours (MAIL_DAILY_LIMIT). */
  mailDailyLimit?: number;
  /** Production deployment (admin health card). */
  production?: boolean;
  /**
   * Administrators need two-factor sign-in for every admin route, and a fresh second factor (MFA_STEP_UP_SECONDS)
   * for changes and for reading an account's support data (security audit 2026-11-29, H4). Production: on.
   */
  adminMfaRequired?: boolean;
  /** Secret for the daily wealth-snapshot cron endpoint. */
  cronSecret?: string;
  /** The host's monitoring folder (MONITOR_DIR, read-only) for the status page's server and backup checks. */
  monitorDir?: string;
  /** The API's own request metrics (long-running server only): counted on every response, sampled for the status page. */
  requestMetrics?: RequestMetrics;
  /** Admin aggregate cache lifetime (ms); tests set 0. */
  adminCacheMs?: number;
  /** Per-account cache of a few expensive reads (lib/user-cache.ts): long-running server only, none by default. */
  userCache?: UserCache | null;
  /** Accounts with financial data needed before platform money totals are shown (default ADMIN_MIN_CONTRIBUTORS). */
  adminMinContributors?: number;
  /** Rate limits (defaults: lib/rate-limit.ts; RATE_LIMITS in production). */
  rateLimits?: RateLimits;
  /** Sessions unused for this many days expire. */
  sessionIdleDays?: number;
  /** AI assistant provider (null: not configured — the assistant reports it is unavailable). */
  aiProvider?: AiProvider | null;
  aiLimits?: { dailyTokens: number; maxOutputTokens: number; dailyQuestions?: number; freeTier?: boolean; dailyRequests?: number };
  /** Web push keys (null: device notifications off). */
  vapid?: VapidConfig | null;
  /** Firebase service account for the Android app's notifications (null: off). */
  fcm?: FcmConfig | null;
  /** EGX market data (default: none — manual prices only). */
  marketData?: MarketData;
  /** What the privacy policy states about this deployment (provider names, contact address); see lib/privacy-facts.ts. */
  privacyFacts?: PrivacyFacts;
  /** `?date=` may stand in for today (tests, local development). Default: everywhere except production. */
  clientDates?: boolean;
}

/** A server started without its configuration (tests, local tools): nothing external configured. */
const NO_PRIVACY_FACTS: PrivacyFacts = { contactEmail: null, aiProvider: null, emailProvider: null, databaseHost: 'local', hosting: 'self_hosted', marketData: null, push: false };

/** A local server only answers to local host names by default. */
export const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '::1'] as const;

/** Host header → bare host name: "localhost:4000" → "localhost", "[::1]:4000" → "::1". */
export function hostName(header: string | undefined): string {
  const h = (header ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']') === -1 ? undefined : h.indexOf(']'));
  return h.split(':')[0] ?? '';
}

const unauthorized = { error: { code: 'UNAUTHORIZED', message: 'انتهت الجلسة، سجّل الدخول مرة أخرى' } } as const;

export async function buildApp({
  db,
  logger = false,
  corsOrigin = true,
  allowedHosts = DEFAULT_ALLOWED_HOSTS,
  trustProxy = false,
  secureCookies = false,
  mailer = consoleMailer,
  appUrl = 'http://localhost:5173',
  failureDelayMs,
  emailConfigured = false,
  mailDailyLimit,
  production = false,
  adminMfaRequired = false,
  cronSecret,
  monitorDir,
  requestMetrics,
  adminCacheMs,
  userCache = null,
  adminMinContributors,
  rateLimits = DEFAULT_RATE_LIMITS,
  sessionIdleDays,
  aiProvider = null,
  aiLimits = DEFAULT_AI_LIMITS,
  vapid = null,
  fcm = null,
  marketData = NO_MARKET_DATA,
  privacyFacts = NO_PRIVACY_FACTS,
  clientDates = !production,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger, trustProxy });
  // Production always uses the server's date (lib/clock.ts).
  app.decorate('clientDates', clientDates);
  app.decorate('routeScopes', [] as FastifyInstance['routeScopes']);
  app.decorate('userCache', userCache);
  const hosts = new Set(allowedHosts.map((h) => h.toLowerCase()));

  // DNS-rebinding protection: a hostile page whose domain resolves to
  // 127.0.0.1 would otherwise be same-origin with a local API.
  if (!hosts.has('*')) {
    app.addHook('onRequest', async (req, reply) => {
      if (!hosts.has(hostName(req.headers.host))) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'غير مسموح بالوصول من هذا العنوان' } });
      }
    });
  }

  // Cross-site request protection (in addition to the SameSite=Strict cookie): a state-changing
  // request that names a foreign Origin, or that the browser marks as cross-site, is refused.
  const trustedOrigins = new Set([appUrl, ...(typeof corsOrigin === 'string' ? corsOrigin.split(',') : [])].map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean));
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || req.routeOptions.config.bearer) return;
    const origin = req.headers.origin;
    let sameHost = false;
    try {
      sameHost = !!origin && new URL(origin).host === req.headers.host;
    } catch {
      sameHost = false;
    }
    const crossSite = req.headers['sec-fetch-site'] === 'cross-site';
    if ((origin && !sameHost && !trustedOrigins.has(origin)) || (crossSite && !(origin && trustedOrigins.has(origin)))) {
      await logSecurityEvent(db, { kind: 'request_rejected', client: req.ip, detail: { reason: 'cross-site', method: req.method, route: req.routeOptions.url ?? null } });
      return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'طلب غير مسموح من موقع آخر' } });
    }
  });

  // Authentication: every route except the public ones needs a valid session.
  // The user id comes from the session row, never from the request.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS' || req.routeOptions.config.public) return;
    // A device route takes only a device token (never the cookie); every other route only the cookie.
    const session = req.routeOptions.config.device
      ? await resolveDevice(db, bearerToken(req.headers.authorization))
      : await resolveSession(db, readCookie(req.headers.cookie, SESSION_COOKIE), sessionIdleDays);
    if (!session) return reply.status(401).send(unauthorized);
    req.auth = session;
    if (req.routeOptions.config.admin && session.role !== 'admin') {
      return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'هذه الصفحة متاحة لمديري المنصة فقط' } });
    }
    // Administrators: two-factor sign-in for every admin route, and a recent second factor for changes and for an
    // account's support data. No other route or token reaches admin routes (device and bearer routes are never admin).
    if (req.routeOptions.config.admin && adminMfaRequired) {
      const url = req.routeOptions.url ?? '';
      const refuse = async (code: string, message: string) => {
        await logSecurityEvent(db, { kind: 'mfa_required_refused', userId: session.userId, client: req.ip, detail: { code, route: url } });
        return reply.status(403).send({ error: { code, message } });
      };
      if (!(await isMfaEnabled(db, session.userId))) return refuse('MFA_ENROLLMENT_REQUIRED', 'صفحات الإدارة تحتاج تفعيل التحقق بخطوتين لحسابك أولاً (الإعدادات ← الحساب).');
      if (!session.mfaAt) return refuse('MFA_REQUIRED', 'سجّل الدخول من جديد بالتحقق بخطوتين للوصول إلى صفحات الإدارة.');
      const sensitive = req.method !== 'GET' || url.startsWith('/api/admin/support/');
      if (sensitive && Date.now() - session.mfaAt.getTime() > MFA_STEP_UP_SECONDS * 1000) {
        return refuse('MFA_STEP_UP_REQUIRED', 'أدخل رمز التحقق من تطبيق المصادقة لتأكيد هذا الإجراء.');
      }
    }
  });

  // Rate limits on sensitive / expensive routes (after authentication, so a user's own budget is used).
  app.addHook('onRequest', async (req) => {
    const buckets = req.routeOptions.config.rateLimit;
    if (!buckets || req.method === 'OPTIONS') return;
    const key = req.auth ? `user:${req.auth.userId}` : `ip:${req.ip}`;
    for (const bucket of typeof buckets === 'string' ? [buckets] : buckets) await consume(db, bucket, key, rateLimits[bucket]);
  });

  // Authorization: each data route runs in one transaction as the signed-in user
  // (Row Level Security + restricted role). The transaction is committed when the
  // response is about to be sent — and rolled back for an error response — so a
  // client never receives success for data that wasn't saved.
  app.addHook('onRoute', (route: RouteOptions) => {
    const config = (route.config ?? {}) as { public?: boolean; tenant?: boolean; admin?: boolean; device?: boolean };
    for (const method of [route.method].flat()) {
      app.routeScopes.push({
        method,
        url: route.url,
        scope: config.public ? 'public' : config.tenant !== false ? 'tenant' : config.admin ? 'admin' : config.device ? 'device' : 'account',
      });
    }
    // Fail closed: an /api/admin route that forgot `admin: true` would serve any signed-in user, so it never starts.
    if (route.url.startsWith('/api/admin') && (config.admin !== true || config.public)) {
      throw new Error(`Admin route ${route.method} ${route.url} must be declared with config.admin = true`);
    }
    if (config.public || config.tenant === false) return;
    const handler = route.handler;
    route.handler = async function tenantHandler(req, reply) {
      if (!req.auth) return reply.status(401).send(unauthorized);
      // The handler waits until the transaction is attached to the request: a handler that replies
      // before its first await would otherwise reach onSend with no transaction to commit.
      let attached!: () => void;
      const ready = new Promise<void>((resolve) => (attached = resolve));
      const display = req.auth.display;
      const txn = await openRequestTransaction(db, req.auth.userId, async () => {
        await ready;
        // The account's currency and language for everything the handler formats or says; a GET (which changes no
        // records it reads) also shares the reads it repeats (lib/read-memo.ts).
        const run = () => withDisplay(display, () => handler.call(this, req, reply));
        return req.method === 'GET' ? withReadMemo(run) : run();
      });
      req.tenantTxn = txn;
      req.commitEarly = async () => {
        if (req.tenantTxn !== txn) throw new Error('The request transaction is already finished');
        // Exactly what onSend saves before a successful commit (the response will be a success).
        await beforeCommit(req, 200, undefined);
        await txn.finish(true);
        req.tenantTxn = undefined;
      };
      const userId = req.auth.userId;
      req.runAfterCommit = <T>(fn: () => Promise<T>) => {
        if (req.tenantTxn) throw new Error('runAfterCommit is for after commitEarly');
        return withoutReadMemo(() => runAsTenant(db, userId, () => withDisplay(display, fn)));
      };
      attached();
      try {
        return await txn.result;
      } catch (err) {
        await txn.finish(false);
        throw err;
      }
    };
  });

  /**
   * Whether a gamification event can change anything. Reading a page that counts as reviewing (debts, recurring
   * transactions, the payday plan) records that feature's day; once today's is recorded, opening the page again
   * adds nothing (the streak counted it too), so the challenges aren't evaluated again on every view. Any event that
   * earns XP, or comes with a change of records, is always handled.
   */
  async function isNewActivity(q: Database, method: string, ev: GamificationEvent): Promise<boolean> {
    const feature = ev.feature;
    if (method !== 'GET' || ev.action || !feature) return true;
    // In its own savepoint: a failed check (it never should) leaves the request's transaction usable.
    return q
      .transaction(async (tx) => {
        const { rows } = await tx.query<{ seen: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM gamification_activity WHERE day = current_date AND feature = $1) AS seen',
          [feature],
        );
        return !rows[0]!.seen;
      })
      .catch(() => true);
  }

  /**
   * After a request that may have changed records: the account's cached answers are retired (any write of its own,
   * or a GET that saved gamification progress), or every account's (the daily jobs and other internal paths, admin
   * changes — they can touch any account). A plain read retires nothing.
   */
  function retireCachedAnswers(req: FastifyRequest): void {
    if (!userCache) return;
    const url = req.routeOptions.url ?? '';
    const write = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    if (url.startsWith('/api/internal') || (write && url.startsWith('/api/admin'))) userCache.clear();
    else if (req.auth && (write || req.changedRecords)) userCache.bump(req.auth.userId);
  }

  /** What is saved with a request's data just before its transaction commits; none of it can fail the request. */
  async function beforeCommit(req: FastifyRequest, statusCode: number, payload: unknown): Promise<void> {
    const txn = req.tenantTxn;
    if (!txn) return;
    // Feature usage (no values) is saved with the data it describes.
    const event = activityFor(req.method, req.routeOptions.url, statusCode);
    if (event) {
      await txn.db
        .transaction((tx) => tx.query('INSERT INTO activity_events (kind, feature) VALUES ($1, $2) ON CONFLICT DO NOTHING', [event.kind, event.feature]))
        .catch((err: unknown) => req.log.warn({ err }, 'Activity event not recorded'));
    }
    // Gamification (streak, XP, challenges, achievements) for meaningful actions.
    const gEvent = gamificationEventFor(req.method, req.routeOptions.url, statusCode, payload);
    if (gEvent && (await isNewActivity(txn.db, req.method, gEvent))) {
      await txn.db.transaction((tx) => onEvent(tx, gEvent)).catch((err: unknown) => req.log.warn({ err }, 'Gamification not updated'));
      req.changedRecords = true;
    }
    // Budget thresholds of the current month, after any change (and when the budget or dashboard is read, which
    // also catches expenses a scheduled job created); recorded once each.
    const url = req.routeOptions.url;
    if (req.auth && statusCode < 400 && (req.method !== 'GET' || url === '/api/budgets' || url === '/api/dashboard')) {
      const display = req.auth.display;
      const notices = await txn.db
        .transaction((tx) => checkBudgetThresholds(tx, today(), display))
        .catch((err: unknown) => (req.log.warn({ err }, 'Budget thresholds not checked'), []));
      if (notices.some((n) => n.notified)) req.budgetNoticed = true;
    }
  }

  app.addHook('onSend', async (req, reply, payload) => {
    if (req.tenantTxn) {
      await beforeCommit(req, reply.statusCode, payload);
      try {
        await req.tenantTxn.finish(reply.statusCode < 400);
        if (reply.statusCode < 400) req.cacheStore?.();
      } catch (err) {
        req.log.error({ err }, 'Commit failed');
        reply.status(500).header('Content-Type', 'application/json; charset=utf-8');
        payload = JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: INTERNAL_ERROR_MESSAGE } });
      }
    }
    // Committed (or rolled back): the account's cached answers no longer hold after any of its writes.
    retireCachedAnswers(req);
    // Defensive headers: API responses are data, never pages to frame or cache.
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    // A stored upload (lib/image-upload.ts uploadHeaders) asks for a sandbox on top; nothing can loosen the policy.
    const sandboxed = String(reply.getHeader('Content-Security-Policy') ?? '').includes('sandbox');
    reply.header('Content-Security-Policy', `default-src 'none'; frame-ancestors 'none'${sandboxed ? '; sandbox' : ''}`);
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
  await app.register(cors, { origin: corsOrigin, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] });

  // Safety net: a request that ends without a response (e.g. the client went away) never leaves its transaction open.
  app.addHook('onResponse', async (req, reply) => {
    // Request metrics: in memory, route template + status + time only; they can never fail a request.
    if (requestMetrics) {
      try {
        requestMetrics.record(req.method, req.routeOptions.url, reply.statusCode, reply.elapsedTime, req.monitoringErrorCode);
      } catch {
        /* metrics are best effort */
      }
    }
    await req.tenantTxn?.finish(false).catch(() => undefined);
    // Again once the response is out: a write's follow-up (lib/early-commit) may have saved more after onSend.
    retireCachedAnswers(req);
    // A budget notice was saved: wake the account's devices now (if it allows device notifications), not at the daily push.
    if (req.budgetNoticed && req.auth && reply.statusCode < 400 && vapid) {
      await pushToUser(db, vapid, req.auth.userId).catch((err: unknown) => req.log.warn({ err }, 'Budget notice not pushed'));
    }
    // Any successful change may have left a new notification: wake the account's phones now (only if something new is unread).
    if (fcm && req.auth && req.method !== 'GET' && req.method !== 'HEAD' && reply.statusCode < 400) {
      await wakeUserDevices(db, fcm, req.auth.userId).catch((err: unknown) => req.log.warn({ err }, 'App notification not sent'));
    }
  });
  app.addHook('onRequestAbort', async (req) => {
    try {
      requestMetrics?.abort(req.routeOptions.url);
    } catch {
      /* metrics are best effort */
    }
    await req.tenantTxn?.finish(false).catch(() => undefined);
    retireCachedAnswers(req);
  });

  app.setErrorHandler(async (error, req, reply) => {
    req.monitoringErrorCode = safeErrorCode(error);
    if (error instanceof RateLimitError) {
      reply.header('Retry-After', String(error.retryAfter));
      await logSecurityEvent(db, { kind: 'rate_limited', userId: req.auth?.userId ?? null, client: req.ip, detail: { bucket: error.bucket, route: req.routeOptions.url ?? null } });
    }
    return errorHandler(error, req, reply);
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } }),
  );

  // Public: the privacy policy is readable before signing up.
  app.get('/api/legal/privacy', { config: { public: true } }, async () => ({ data: privacyFacts }));

  app.get('/api/health', { config: { public: true } }, async () => {
    const { rows } = await db.query<{ ok: number }>('SELECT 1 AS ok');
    return { data: { status: 'ok', database: rows[0]?.ok === 1 ? 'ok' : 'error' } };
  });

  authRoutes(app, { db, mailer, appUrl, secureCookies, failureDelayMs, rateLimits, sessionIdleDays, mailDailyLimit, adminMfaRequired });
  // The assistant's questions a day per account (null while it is off): its status, the admin's usage and the plan page agree.
  const aiPerDay = aiProvider ? Math.min(rateLimits.aiDay.max, aiLimits.dailyQuestions ?? DEFAULT_AI_LIMITS.dailyQuestions) : null;
  adminRoutes(app, {
    db,
    emailConfigured,
    mailer,
    appUrl,
    mailDailyLimit,
    aiConfigured: aiProvider !== null,
    ai: aiProvider
      ? {
          model: aiProvider.model,
          freeTier: aiLimits.freeTier ?? false,
          perUserDaily: aiPerDay ?? 0,
          dailyRequests: aiLimits.dailyRequests ?? DEFAULT_AI_LIMITS.dailyRequests,
        }
      : null,
    vapid,
    fcm,
    production,
    cronSecret,
    monitorDir,
    requestMetrics,
    marketData,
    cacheMs: adminCacheMs,
    minContributors: adminMinContributors,
  });
  adminMarketRoutes(app, { db, marketData });
  onboardingRoutes(app, db);
  // Financial data: these modules only ever see the signed-in user's scoped database.
  referenceRoutes(app, tenantDb, { emailAvailable: mailer.enabled, aiAvailable: aiProvider !== null, pushAvailable: vapid !== null });
  incomeExpenseRoutes(app, tenantDb);
  deviceRoutes(app, db, tenantDb);
  updatesRoutes(app, db, tenantDb);
  smsTemplatesRoutes(app, db, tenantDb);
  appBannersRoutes(app, db, tenantDb);
  billingRoutes(app, db, { aiPerDay });
  referralRoutes(app, db, appUrl);
  adminSupportRoutes(app, db);
  goldRoutes(app, tenantDb);
  certificateRoutes(app, tenantDb);
  assetRoutes(app, tenantDb);
  zakatRoutes(app, tenantDb, marketData);
  uncleMoneyRoutes(app, tenantDb);
  transferRoutes(app, tenantDb);
  exchangeRateRoutes(app, tenantDb);
  settlementRoutes(app, tenantDb);
  transactionRoutes(app, tenantDb);
  reportRoutes(app, tenantDb, marketData);
  notificationRoutes(app, tenantDb, { emailAvailable: emailConfigured, pushAvailable: vapid !== null });
  workspaceRoutes(app, db, tenantDb);
  importExportRoutes(app, tenantDb, marketData);
  gamificationRoutes(app, tenantDb);
  recurringRoutes(app, tenantDb);
  planningRoutes(app, tenantDb, marketData);
  salaryRoutes(app, tenantDb);
  creditCardRoutes(app, tenantDb, db);
  freelanceRoutes(app, tenantDb);
  investmentRoutes(app, tenantDb, marketData);
  marketDataRoutes(app, tenantDb, marketData);
  thndrRoutes(app, tenantDb);
  investmentInsightsRoutes(app, tenantDb, marketData);
  investmentIntelligenceRoutes(app, tenantDb, marketData);
  strategyLabRoutes(app, tenantDb);
  investmentPlanningRoutes(app, tenantDb, marketData);
  investmentActionRoutes(app, tenantDb, marketData);
  investmentSubscriptionRoutes(app, tenantDb);
  investmentCloudRoutes(app, tenantDb);
  investmentRewardsRoutes(app, tenantDb, marketData);
  insightsRoutes(app, tenantDb, marketData);
  aiRoutes(app, { db, provider: aiProvider, limits: aiLimits, rateLimits, marketData }, tenantDb);
  pushRoutes(app, tenantDb, db, vapid, fcm);
  // Remote MCP server (Pro) and its OAuth authorization server: AI clients connected to the user's own account.
  mcpRoutes(app, { db, appUrl, rateLimits, marketData });
  return app;
}
