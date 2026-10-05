import { mkdirSync } from 'node:fs';
import { configureTimeZone } from '@pfm/shared';
import { buildApp } from './app';
import { loadConfig } from './config';
import { openDatabase } from './db/client';
import { runMigrations } from './db/migrate';

const config = loadConfig();
// The one place the application timezone is applied (shared helpers + DB sessions).
configureTimeZone(config.timezone);
mkdirSync(config.dataDir, { recursive: true });

const db = await openDatabase({ dataDir: config.dataDir });
const migrations = await runMigrations(db);
const app = await buildApp({ db, logger: { level: config.logLevel }, corsOrigin: config.corsOrigin, allowedHosts: config.allowedHosts });

app.log.info({ dataDir: config.dataDir, timezone: config.timezone, applied: migrations.applied }, 'Database ready');

const shutdown = async () => {
  await app.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
