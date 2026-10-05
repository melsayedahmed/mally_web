/**
 * Copy the local database (PGlite, PFM_DATA_DIR) into a hosted PostgreSQL
 * database, e.g. before the first Vercel deployment:
 *
 *   npm run db:copy -- "postgres://user:password@host/db?sslmode=require"
 *   npm run db:copy -- "<url>" --replace     (overwrite a target that already has data)
 *
 * Stop the local dev server first (PGlite allows one process at a time).
 */
import { configureTimeZone } from '@pfm/shared';
import { loadConfig } from '../config';
import { openDatabase } from './client';
import { CopyRefusedError, copyDatabase } from './copy';

const args = process.argv.slice(2);
const targetUrl = args.find((a) => !a.startsWith('--')) ?? process.env.TARGET_DATABASE_URL;
if (!targetUrl) {
  process.stderr.write('Usage: npm run db:copy -- "<postgres connection string>" [--replace]\n');
  process.exit(1);
}

const config = loadConfig({ ...process.env, DATABASE_URL: '', POSTGRES_URL: '' });
configureTimeZone(config.timezone);
const source = await openDatabase({ dataDir: config.dataDir });
const target = await openDatabase({ databaseUrl: targetUrl, poolMax: 1 });
try {
  const { tables } = await copyDatabase(source, target, { replace: args.includes('--replace') });
  for (const t of tables) process.stdout.write(`${t.name.padEnd(28)} ${t.rows}\n`);
  process.stdout.write(`\nCopied ${tables.reduce((s, t) => s + t.rows, 0)} rows from ${config.dataDir}; every table verified identical.\n`);
} catch (err) {
  process.stderr.write(`${err instanceof CopyRefusedError ? err.message : err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await source.close();
  await target.close();
}
