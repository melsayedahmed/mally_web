/**
 * Historical XP for the features added after the gamification launch
 * (migration 0066): freelance clients and projects, card installment
 * purchases, card purchases, cards, gold sales, clouds, income sources and
 * zakat calculations.
 *
 *   npm run xp:backfill -w @pfm/api                # dry run: counts only, writes nothing
 *   npm run xp:backfill -w @pfm/api -- --apply     # credits what is missing
 *
 * Safe to repeat or resume: each award has the live unique key per account,
 * so a second run credits nothing already credited; each account is its own
 * transaction. It never changes financial records, balances, achievements,
 * challenges, leagues or notifications. Prints counts only — no names,
 * emails or amounts of money. Requires migration 0066 (it does not migrate).
 */
import { configureTimeZone } from '@pfm/shared';
import { loadConfig } from '../config';
import { backfillXpCoverage } from '../gamification/backfill';
import { openDatabase } from './client';

const apply = process.argv.includes('--apply');
const config = loadConfig();
configureTimeZone(config.timezone);
const db = await openDatabase(config.databaseUrl ? { databaseUrl: config.databaseUrl, poolMax: config.databasePoolMax } : { dataDir: config.dataDir });
try {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM schema_migrations WHERE id = '0066_xp_coverage'`);
  if (!rows[0]!.n) throw new Error('Migration 0066_xp_coverage is not applied; run the app (or npm run db:migrate) first.');
  const started = Date.now();
  const s = await backfillXpCoverage(db, { apply, onError: (userId, err) => console.error(`account ${userId}: ${err instanceof Error ? err.message : 'error'}`) });
  console.log(`Database: ${config.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : config.dataDir}`);
  console.log(apply ? 'XP credited.' : 'Dry run — nothing was written. Run again with --apply to credit.');
  console.log(`Accounts: ${s.accounts} · ${apply ? 'credited' : 'with XP to credit'}: ${s.accountsCredited} · failed: ${s.failed}`);
  console.table(s.rows);
  for (const [id, xp] of s.perAccount) console.log(`account ${id}: +${xp} XP`);
  console.log(`XP: ${[...s.perAccount.values()].reduce((a, b) => a + b, 0)} · ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (apply) {
    await db.query(`INSERT INTO job_runs (job, status, steps, finished_at) VALUES ('xp_coverage_backfill', $1, $2::jsonb, now())`, [
      s.failed ? 'partial' : 'ok',
      JSON.stringify({ accounts: s.accounts, credited: s.accountsCredited, failed: s.failed, rows: s.rows }),
    ]);
  }
  if (s.failed) process.exitCode = 1;
} finally {
  await db.close();
}
