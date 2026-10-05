import { resolve } from 'node:path';
import { DEFAULT_TIMEZONE, isValidTimeZone } from '@pfm/shared';

export interface AuthConfig {
  /** The single owner's password (APP_PASSWORD). */
  password: string;
  /** Key that signs session cookies (SESSION_SECRET). */
  secret: string;
  /** Send cookies over HTTPS only (production). */
  secureCookies: boolean;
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
  /** Password protection; null when the API is only reachable locally and no password is set. */
  auth: AuthConfig | null;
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

export const MIN_PASSWORD_LENGTH = 12;
export const MIN_SECRET_LENGTH = 32;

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

  const password = env.APP_PASSWORD ?? '';
  const secret = env.SESSION_SECRET ?? '';
  if (production && !password) {
    problems.push('APP_PASSWORD is required in production: without it anyone with the URL could read the financial data');
  }
  if (password && password.length < MIN_PASSWORD_LENGTH) {
    problems.push(`APP_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (password && secret.length < MIN_SECRET_LENGTH) {
    problems.push(`SESSION_SECRET must be set to a random value of at least ${MIN_SECRET_LENGTH} characters when APP_PASSWORD is set`);
  }

  const databasePoolMax = Number(env.DATABASE_POOL_MAX ?? 3);
  if (!Number.isInteger(databasePoolMax) || databasePoolMax < 1) {
    problems.push('DATABASE_POOL_MAX must be a whole number of at least 1');
  }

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
    // deployment is reached through its own domains and protected by the password.
    allowedHosts: list(env.ALLOWED_HOSTS ?? (onVercel ? '*' : 'localhost,127.0.0.1,::1')),
    auth: password ? { password, secret, secureCookies: production } : null,
    timezone,
  };
}
