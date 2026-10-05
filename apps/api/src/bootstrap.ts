import { mkdirSync } from 'node:fs';
import { configureTimeZone } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import type { AppConfig } from './config';
import { type Database, openDatabase } from './db/client';
import { type MigrationResult, runMigrations } from './db/migrate';

export interface Application {
  app: FastifyInstance;
  db: Database;
  migrations: MigrationResult;
}

/** Open the database, bring its schema up to date and build the HTTP app (shared by every entry point). */
export async function createApplication(config: AppConfig, { trustProxy = false } = {}): Promise<Application> {
  // The one place the application timezone is applied (shared helpers + DB sessions).
  configureTimeZone(config.timezone);
  if (!config.databaseUrl) mkdirSync(config.dataDir, { recursive: true });

  const db = await openDatabase(
    config.databaseUrl ? { databaseUrl: config.databaseUrl, poolMax: config.databasePoolMax } : { dataDir: config.dataDir },
  );
  try {
    const migrations = await runMigrations(db);
    const app = await buildApp({
      db,
      logger: { level: config.logLevel },
      corsOrigin: config.corsOrigin,
      allowedHosts: config.allowedHosts,
      auth: config.auth,
      trustProxy,
    });
    return { app, db, migrations };
  } catch (err) {
    await db.close().catch(() => undefined);
    throw err;
  }
}
