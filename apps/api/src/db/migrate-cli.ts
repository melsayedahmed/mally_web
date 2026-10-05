import { configureTimeZone } from '@pfm/shared';
import { loadConfig } from '../config';
import { openDatabase } from './client';
import { runMigrations } from './migrate';

const config = loadConfig();
configureTimeZone(config.timezone);
const db = await openDatabase(config.databaseUrl ? { databaseUrl: config.databaseUrl, poolMax: config.databasePoolMax } : { dataDir: config.dataDir });
try {
  const { applied, skipped } = await runMigrations(db);
  console.log(`Database: ${config.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : config.dataDir}`);
  console.log(`Applied: ${applied.length ? applied.join(', ') : 'none'}`);
  console.log(`Already up to date: ${skipped.length}`);
} finally {
  await db.close();
}
