/**
 * Stock-market rewards backfill: evaluates every account with investment data
 * against its existing records and awards the tasks, challenges and
 * achievements it already qualified for (with the records' own dates).
 *
 *   npm run rewards:backfill -w @pfm/api -- --dry-run   # counts only, writes nothing
 *   npm run rewards:backfill -w @pfm/api                # awards what is missing
 *
 * Safe to repeat or resume after an interruption: each award has a unique key
 * per account, so a second run awards nothing already awarded; each account
 * is its own transaction (an account that fails is reported and skipped).
 * It never changes financial records, balances or XP. Prints counts only —
 * no names, emails or amounts. Requires migration 0048 (it does not migrate).
 */
import { configureTimeZone, today } from '@pfm/shared';
import { loadConfig } from '../config';
import { backfillAll } from '../services/stock-rewards.service';
import { openDatabase } from './client';

const dryRun = process.argv.includes('--dry-run');
const config = loadConfig();
configureTimeZone(config.timezone);
const db = await openDatabase(config.databaseUrl ? { databaseUrl: config.databaseUrl, poolMax: config.databasePoolMax } : { dataDir: config.dataDir });
try {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM schema_migrations WHERE id = '0048_stock_rewards'`);
  if (!rows[0]!.n) throw new Error('Migration 0048_stock_rewards is not applied; run the app (or npm run db:migrate) first.');
  const m = config.marketData;
  const availability = { prices: Boolean(m?.licenseConfirmed), news: Boolean(m?.licenseConfirmed && m.newsLicenseConfirmed) };
  const started = Date.now();
  const s = await backfillAll(db, today(), availability, { dryRun, onError: (userId, err) => console.error(`account ${userId}: ${err instanceof Error ? err.name : 'error'}`) });
  console.log(`Database: ${config.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : config.dataDir}`);
  console.log(dryRun ? 'Dry run — nothing was written.' : 'Awards written.');
  console.log(`Accounts evaluated: ${s.accounts} · with new awards: ${s.accountsAwarded} · failed: ${s.failed}`);
  console.log(`Awards: ${s.awards.task} tasks · ${s.awards.challenge} challenges · ${s.awards.achievement} achievements (${s.historicalAwards} from activity before launch)`);
  console.log(`Points: ${s.points} · ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (s.failed) process.exitCode = 1;
} finally {
  await db.close();
}
