import { configureTimeZone } from '@pfm/shared';
import { loadConfig } from '../config';
import { openDatabase } from './client';
import { runMigrations } from './migrate';

const config = loadConfig();
configureTimeZone(config.timezone);
const db = await openDatabase({ dataDir: config.dataDir });
try {
  const { applied, skipped } = await runMigrations(db);
  console.log(`Database: ${config.dataDir}`);
  console.log(`Applied: ${applied.length ? applied.join(', ') : 'none'}`);
  console.log(`Already up to date: ${skipped.length}`);
} finally {
  await db.close();
}
