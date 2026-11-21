import { resolve } from 'node:path';
import { DEFAULT_TIMEZONE, isValidTimeZone } from '@pfm/shared';
import { type AiConfig, aiConfigFrom } from './ai/provider';
import { type MarketDataConfig, marketDataConfigFrom } from './market-data/provider';
import { type SmtpConfig, smtpConfigFrom } from './lib/mailer';
import { type RateLimits, rateLimitsFrom } from './lib/rate-limit';
import { type VapidConfig, vapidConfigFrom } from './lib/web-push';

export interface MailConfig {
  /** SMTP account (SMTP_USER + SMTP_PASS, e.g. Gmail with an App Password); preferred when set. */
  smtp: SmtpConfig | null;
  /** Resend API key (RESEND_API_KEY); used when SMTP is not set. Neither: development prints mail to the console. */
  resendApiKey: string | undefined;
  /** Sender, e.g. "Mally System <mallyfinancemanagement@gmail.com>" (MAIL_FROM; defaults to the SMTP account). */
  from: string;
  /** At most this many notification emails per 24 hours (MAIL_DAILY_LIMIT; Gmail allows about 500). */
  dailyLimit: number;
  /** Why the SMTP settings were ignored, if they were (logged at startup; never contains the password). */
  warning: string | null;
}

export interface AppConfig {
  port: number;
  host: string;
  /** PostgreSQL connection string; when set it is used instead of the local PGlite directory. */
  databaseUrl: string | undefined;
  /** Maximum PostgreSQL connections per process (DATABASE_POOL_MAX). */
  databasePoolMax: number;
  dataDir: string;
  corsOrigin: string | boolean;
  logLevel: string;
  /** Host names the API answers to (ALLOWED_HOSTS, comma separated); "*" allows any. */
  allowedHosts: string[];
  /** Rate limits (RATE_LIMITS JSON overrides the defaults). */
  rateLimits: RateLimits;
  /** SESSION_IDLE_DAYS: sessions unused this long expire (default 14). */
  sessionIdleDays: number;
  /** Production: Secure cookies, no console mail. */
  production: boolean;
  /**
   * Public address of the web app, used in password-reset links (APP_URL).
   * Never taken from the request's Host header, which a client controls.
   */
  appUrl: string;
  mail: MailConfig;
  /** AI assistant provider; null = not configured (the assistant says so). */
  ai: AiConfig | null;
  /** Web push keys; null = device notifications off. */
  vapid: VapidConfig | null;
  /** EGX market-data provider (MARKET_DATA_*); null = manual prices only. */
  marketData: MarketDataConfig | null;
  /** Secret Vercel Cron sends to the daily wealth-snapshot endpoint (CRON_SECRET); unset disables it. */
  cronSecret: string | undefined;
  /** MONITOR_DIR: the host's monitoring folder, mounted read-only (deploy/vps); unset: server and backup checks are unknown. */
  monitorDir: string | undefined;
  /** NEWS_SOURCES: unset = the approved default sources, "off" = none, "all", or a comma list of source ids. */
  newsSources: string | undefined;
  /**
   * The single application timezone (IANA name). Defined only here, from
   * APP_TIMEZONE; applied at startup to the shared date helpers, every
   * database session, and served to the web app via GET /api/config.
   */
  timezone: string;
}

/** Invalid or missing configuration. The message lists every problem and never includes secret values. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  }
}

const list = (value: string) => value.split(',').map((h) => h.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const problems: string[] = [];
  const onVercel = env.VERCEL === '1';
  const production = onVercel || env.NODE_ENV === 'production';

  const timezone = env.APP_TIMEZONE?.trim() || DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timezone)) {
    problems.push(`APP_TIMEZONE is not a valid IANA timezone: "${timezone}" (example: Africa/Cairo)`);
  }

  // Vercel's Postgres integrations expose POSTGRES_URL; DATABASE_URL wins when both exist.
  const databaseUrl = env.DATABASE_URL?.trim() || env.POSTGRES_URL?.trim() || undefined;
  if (onVercel && !databaseUrl) {
    problems.push('DATABASE_URL is required on Vercel: the function filesystem is temporary, so a local database would lose data');
  }

  const databasePoolMax = Number(env.DATABASE_POOL_MAX ?? 3);
  let rateLimits: RateLimits = rateLimitsFrom(undefined);
  try {
    rateLimits = rateLimitsFrom(env.RATE_LIMITS);
  } catch (err) {
    problems.push((err as Error).message);
  }
  const sessionIdleDays = Number(env.SESSION_IDLE_DAYS ?? 14);
  if (!Number.isInteger(sessionIdleDays) || sessionIdleDays < 1 || sessionIdleDays > 365) problems.push('SESSION_IDLE_DAYS must be a whole number of days between 1 and 365');
  if (!Number.isInteger(databasePoolMax) || databasePoolMax < 1) {
    problems.push('DATABASE_POOL_MAX must be a whole number of at least 1');
  }

  // Vercel provides the production domain automatically.
  const vercelUrl = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const appUrl = (env.APP_URL?.trim() || (vercelUrl ? `https://${vercelUrl}` : production ? '' : 'http://localhost:5173')).replace(/\/+$/, '');
  if (!appUrl) problems.push('APP_URL is required in production (the public https:// address used in password-reset emails)');
  else if (!/^https?:\/\/[^/\s]+$/.test(appUrl)) problems.push('APP_URL must be an origin such as https://example.com');

  // Email: SMTP (e.g. Gmail + App Password) or Resend. Credentials stay on the server only.
  const { smtp, warning: mailWarning } = smtpConfigFrom(env);
  const resendApiKey = env.RESEND_API_KEY?.trim() || undefined;
  const from = env.MAIL_FROM?.trim() || (smtp ? `Mally System <${smtp.user}>` : 'مالي <onboarding@resend.dev>');
  const mailDailyLimit = Number(env.MAIL_DAILY_LIMIT ?? 400);
  if (!Number.isInteger(mailDailyLimit) || mailDailyLimit < 0 || mailDailyLimit > 100_000) problems.push('MAIL_DAILY_LIMIT must be a whole number between 0 and 100000');
  // AI assistant: off unless a provider key is set (AI_PROVIDER, AI_API_KEY, AI_MODEL…).
  const ai = aiConfigFrom(env, problems);
  // Stock prices: manual only unless a provider is configured (and licensed: MARKET_DATA_LICENSE_CONFIRMED).
  const marketData = marketDataConfigFrom(env, problems);
  // Device notifications (web push): off unless VAPID keys are set.
  const vapid = vapidConfigFrom(env, problems);

  if (problems.length) throw new ConfigError(problems);

  return {
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? '127.0.0.1',
    databaseUrl,
    databasePoolMax,
    dataDir: resolve(env.PFM_DATA_DIR ?? resolve(process.cwd(), 'data', 'pfm')),
    // On Vercel the web app and the API share one origin, so no CORS is needed.
    corsOrigin: env.CORS_ORIGIN ?? (production ? false : 'http://localhost:5173'),
    logLevel: env.LOG_LEVEL ?? 'info',
    // Host checking guards a local server against DNS rebinding; a hosted
    // deployment is reached through its own domains.
    allowedHosts: list(env.ALLOWED_HOSTS ?? (onVercel ? '*' : 'localhost,127.0.0.1,::1')),
    production,
    rateLimits,
    sessionIdleDays,
    appUrl,
    mail: { smtp, resendApiKey, from, dailyLimit: mailDailyLimit, warning: mailWarning },
    ai,
    vapid,
    marketData,
    cronSecret: env.CRON_SECRET?.trim() || undefined,
    monitorDir: env.MONITOR_DIR?.trim() || undefined,
    newsSources: env.NEWS_SOURCES,
    timezone,
  };
}
