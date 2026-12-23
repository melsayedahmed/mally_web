import type { RequestMetrics } from './lib/request-metrics';
import type { UserCache } from './lib/user-cache';
import { mkdirSync } from 'node:fs';
import { createAiProvider } from './ai/provider';
import { configureTimeZone } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { eodhdNews, eodhdProvider } from './market-data/eodhd';
import { enabledSources } from './market-data/news-sources';
import { marketDataFrom } from './market-data/provider';
import type { AppConfig } from './config';
import { type Database, openDatabase } from './db/client';
import { type MigrationResult, runMigrations, verifyMigrations } from './db/migrate';
import { type Mailer, consoleMailer, disabledMailer, resendMailer, smtpMailer } from './lib/mailer';
import { privacyFactsFrom } from './lib/privacy-facts';
import { configureSecurityLog } from './lib/security-log';
import { configureSecretBox } from './lib/secret-box';

export interface Application {
  app: FastifyInstance;
  db: Database;
  migrations: MigrationResult;
}

export function mailerFor(config: AppConfig): Mailer {
  if (config.mail.smtp) return smtpMailer(config.mail.smtp, config.mail.from);
  if (config.mail.resendApiKey) return resendMailer(config.mail.resendApiKey, config.mail.from);
  return config.production ? disabledMailer : consoleMailer;
}

/** Open the database, bring its schema up to date and build the HTTP app (shared by every entry point). */
export async function createApplication(
  config: AppConfig,
  { trustProxy = false, requestMetrics, userCache = null }: { trustProxy?: boolean; requestMetrics?: RequestMetrics; userCache?: UserCache | null } = {},
): Promise<Application> {
  // The one place the application timezone is applied (shared helpers + DB sessions).
  configureTimeZone(config.timezone);
  // The security log's pseudonym key (required in production: config.ts).
  configureSecurityLog({ secret: config.securityLogSecret, previous: config.securityLogSecretPrevious });
  // The authenticator secrets' key (required in production: config.ts).
  configureSecretBox({ key: config.mfaEncryptionKey, previous: config.mfaEncryptionKeyPrevious });
  if (!config.databaseUrl) mkdirSync(config.dataDir, { recursive: true });

  const db = await openDatabase(
    config.databaseUrl ? { databaseUrl: config.databaseUrl, poolMax: config.databasePoolMax } : { dataDir: config.dataDir },
  );
  try {
    // On the VPS the schema owner's job has already migrated (MIGRATE_ON_START=false): this login may only verify.
    let migrations: MigrationResult;
    if (config.migrateOnStart) migrations = await runMigrations(db);
    else {
      const { pending } = await verifyMigrations(db);
      if (pending.length) throw new Error(`The database schema is not up to date (${pending.length} pending: ${pending.slice(0, 5).join(', ')}); run the migrate job first`);
      migrations = { applied: [], skipped: [] };
    }
    if (config.mail.warning) console.error(config.mail.warning);
    const app = await buildApp({
      db,
      logger: { level: config.logLevel },
      corsOrigin: config.corsOrigin,
      allowedHosts: config.allowedHosts,
      trustProxy,
      secureCookies: config.production,
      mailer: mailerFor(config),
      appUrl: config.appUrl,
      emailConfigured: Boolean(config.mail.smtp || config.mail.resendApiKey),
      mailDailyLimit: config.mail.dailyLimit,
      production: config.production,
      adminMfaRequired: config.adminMfaRequired,
      cronSecret: config.cronSecret,
      monitorDir: config.monitorDir,
      requestMetrics,
      userCache,
      rateLimits: config.rateLimits,
      sessionIdleDays: config.sessionIdleDays,
      aiProvider: config.ai ? createAiProvider(config.ai) : null,
      aiLimits: config.ai ?? undefined,
      vapid: config.vapid,
      fcm: config.fcm,
      privacyFacts: privacyFactsFrom(config, { vercel: process.env.VERCEL === '1' }),
      marketData: {
        ...marketDataFrom(
          config.marketData,
          (c) => eodhdProvider(c),
          (c) => eodhdNews(c),
        ),
        // Connected news sources: independent of the price provider (refreshed by server.ts's schedule or the news cron path).
        newsSources: enabledSources(config.newsSources),
      },
    });
    return { app, db, migrations };
  } catch (err) {
    await db.close().catch(() => undefined);
    throw err;
  }
}
