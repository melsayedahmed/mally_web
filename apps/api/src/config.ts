import { resolve } from 'node:path';
import { DEFAULT_TIMEZONE, isValidTimeZone } from '@pfm/shared';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  corsOrigin: string | boolean;
  logLevel: string;
  /** Host names the API answers to (ALLOWED_HOSTS, comma separated). */
  allowedHosts: string[];
  /**
   * The single application timezone (IANA name). Defined only here, from
   * APP_TIMEZONE; applied at startup to the shared date helpers, every
   * database session, and served to the web app via GET /api/config.
   */
  timezone: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const timezone = env.APP_TIMEZONE?.trim() || DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timezone)) {
    throw new Error(`APP_TIMEZONE is not a valid IANA timezone: "${timezone}" (example: Africa/Cairo)`);
  }
  return {
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? '127.0.0.1',
    dataDir: resolve(env.PFM_DATA_DIR ?? resolve(process.cwd(), 'data', 'pfm')),
    corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:5173',
    logLevel: env.LOG_LEVEL ?? 'info',
    allowedHosts: (env.ALLOWED_HOSTS ?? 'localhost,127.0.0.1,::1').split(',').map((h) => h.trim()).filter(Boolean),
    timezone,
  };
}
