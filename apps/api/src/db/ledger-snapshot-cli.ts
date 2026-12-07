/**
 * Ledger snapshot: a read-only fingerprint of every table, every wallet balance and the reports built
 * from them, so a change can be shown to move no money it should not (P1: taken before and after each
 * step, then compared).
 *
 *   npx tsx apps/api/src/db/ledger-snapshot-cli.ts snapshot --source <PGlite folder> --out <file.json> [--today YYYY-MM-DD] [--ignore-columns table.column,…]
 *   npx tsx apps/api/src/db/ledger-snapshot-cli.ts compare <before.json> <after.json>
 *
 * Safety:
 * - The source folder is never opened: PGlite writes to any folder it opens, so the source is copied
 *   to a temporary folder inside apps/api/data (git-ignored, like the database itself), the copy is
 *   read and then deleted.
 * - The live local database (apps/api/data/pfm) is refused while anything listens on the API port.
 * - No migration runs. Every user's figures are read inside one transaction that is rolled back.
 * - A snapshot holds real figures, so it is written only inside apps/api/data (git-ignored): any other
 *   --out is refused, and nothing it writes can be committed by mistake.
 *
 * Contents: per table its row count and an order-independent content hash (as db:copy verifies);
 * per user every wallet's balance breakdown, every month's summary from the first recorded day to
 * `--today`, the all-time financial reports, the current month's report, the cash-flow forecast and
 * the smart alerts. `compare` lists every difference by path and exits 1 when there is any.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type IsoDate, type Period, nextDay, nextPeriod, periodOf, today as todayOf } from '@pfm/shared';
import { NO_MARKET_DATA } from '../market-data/provider';
import { getFinancialReports } from '../services/financial-reports.service';
import { forecast, smartAlerts } from '../services/insights.service';
import { getMonthlyReport } from '../services/report.service';
import { getMonthlySummary } from '../services/reporting.service';
import { listWalletsWithBalances } from '../services/wallet.service';
import { type Database, type Queryable, openDatabase } from './client';
import { asTenantWithin } from './tenant';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');
const LIVE_DB = path.join(DATA_DIR, 'pfm');
const insideData = (p: string) => path.relative(DATA_DIR, p) !== '' && !path.relative(DATA_DIR, p).startsWith('..') && !path.isAbsolute(path.relative(DATA_DIR, p));
const API_PORT = Number(process.env.PORT ?? 4000);
const ROLLBACK = Symbol('rollback');

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

interface Snapshot {
  meta: { createdAt: string; source: string; today: IsoDate; lastMigration: string | null; migrations: number; ignoreColumns?: string[] };
  tables: Record<string, { rows: number; hash: string }>;
  users: Record<string, Record<string, Json>>;
}

/** One line of output (copy-cli's way: no console.log). */
const say = (line: string) => process.stdout.write(`${line}
`);

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });
}

/** A section that fails is recorded as its error, so one broken report never hides the others. */
async function section(fn: () => Promise<unknown>): Promise<Json> {
  try {
    return JSON.parse(JSON.stringify(await fn())) as Json;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * `ignoreColumns`: "table.column" entries left out of that table's row hash (the columns a migration adds), so the
 * same data hashes the same before and after it. A table with none hashes each row as a whole; a table with some, as
 * JSON without those keys — take both snapshots of a comparison with the same list.
 */
async function tableFingerprints(db: Queryable, ignoreColumns: string[]): Promise<Snapshot['tables']> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  const out: Snapshot['tables'] = {};
  for (const { name } of rows) {
    const ignored = ignoreColumns.filter((c) => c.startsWith(`${name}.`)).map((c) => c.slice(name.length + 1));
    const row = ignored.length ? `(to_jsonb(t) - $1::text[])::text` : 't::text';
    const { rows: r } = await db.query<{ n: number; h: string | null }>(
      `SELECT count(*)::int AS n, md5(string_agg(${row}, '|' ORDER BY ${row})) AS h FROM ${quote(name)} t`,
      ignored.length ? [ignored] : [],
    );
    out[name] = { rows: r[0]!.n, hash: r[0]!.h ?? 'empty' };
  }
  return out;
}

async function userFigures(tenant: Database, today: IsoDate): Promise<Record<string, Json>> {
  const { rows } = await tenant.query<{ first: IsoDate | null }>(
    `SELECT least((SELECT min(opening_date) FROM wallets), (SELECT min(date) FROM wallet_movements))::text AS first`,
  );
  const first = rows[0]?.first ?? null;
  const current = periodOf(today);
  const months: Record<string, Json> = {};
  if (first && first <= today) {
    for (let p: Period = periodOf(first); p.year < current.year || (p.year === current.year && p.month <= current.month); p = nextPeriod(p)) {
      months[`${p.year}-${String(p.month).padStart(2, '0')}`] = await section(() => getMonthlySummary(tenant, p));
    }
  }
  return {
    firstDate: first,
    wallets: await section(() => listWalletsWithBalances(tenant, {})),
    months,
    financialReportsAllTime: first ? await section(() => getFinancialReports(tenant, { start: first, end: today, endExclusive: nextDay(today) })) : null,
    monthlyReportCurrent: await section(() => getMonthlyReport(tenant, current, NO_MARKET_DATA)),
    forecast: await section(() => forecast(tenant, today)),
    smartAlerts: await section(() => smartAlerts(tenant, today)),
  };
}

async function snapshot(source: string, out: string, today: IsoDate, ignoreColumns: string[] = []): Promise<void> {
  const resolved = path.resolve(source);
  const target = path.resolve(out);
  if (!insideData(target)) throw new Error(`Refused: a snapshot holds real figures and is written only inside ${DATA_DIR} (git-ignored), not ${target}.`);
  if (resolved.toLowerCase() === LIVE_DB.toLowerCase() && (await portInUse(API_PORT))) {
    throw new Error(`Refused: ${resolved} is the live local database and something listens on port ${API_PORT}. Stop the dev server or snapshot a backup.`);
  }
  const work = await mkdtemp(path.join(DATA_DIR, '.ledger-snapshot-'));
  const copy = path.join(work, 'pfm');
  let db: Database | undefined;
  try {
    await cp(resolved, copy, { recursive: true });
    db = await openDatabase({ dataDir: copy });
    const { rows: mig } = await db.query<{ id: string; n: number }>(
      `SELECT max(id) AS id, count(*)::int AS n FROM schema_migrations`,
    );
    const result: Snapshot = {
      meta: { createdAt: new Date().toISOString(), source: resolved, today, lastMigration: mig[0]?.id ?? null, migrations: mig[0]?.n ?? 0, ...(ignoreColumns.length ? { ignoreColumns } : {}) },
      tables: await tableFingerprints(db, ignoreColumns),
      users: {},
    };
    const { rows: users } = await db.query<{ id: number }>('SELECT id FROM users ORDER BY id');
    for (const { id } of users) {
      try {
        await db.transaction(async (tx) => {
          result.users[String(id)] = await asTenantWithin(tx, id, (tenant) => userFigures(tenant, today));
          throw ROLLBACK;
        });
      } catch (err) {
        if (err !== ROLLBACK) result.users[String(id)] = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    await writeFile(target, JSON.stringify(result, null, 2));
    const errors = Object.entries(result.users).flatMap(([u, v]) =>
      Object.entries(v).filter(([, s]) => s && typeof s === 'object' && !Array.isArray(s) && 'error' in s).map(([k]) => `user ${u}: ${k}`),
    );
    say(`Snapshot written: ${out}`);
    say(`  migrations ${result.meta.migrations} (last ${result.meta.lastMigration}), tables ${Object.keys(result.tables).length}, users ${users.length}, today ${today}`);
    say(errors.length ? `  sections that failed: ${errors.join(', ')}` : '  every section read without error');
  } finally {
    await db?.close();
    await rm(work, { recursive: true, force: true });
  }
}

function diff(a: Json | undefined, b: Json | undefined, at: string, out: string[]): void {
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  const isObj = (v: Json | undefined): v is Record<string, Json> | Json[] => v !== null && typeof v === 'object';
  if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff((a as Record<string, Json>)[k], (b as Record<string, Json>)[k], `${at}.${k}`, out);
    return;
  }
  out.push(`${at}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
}

async function compare(beforeFile: string, afterFile: string): Promise<number> {
  const before = JSON.parse(await readFile(beforeFile, 'utf8')) as Snapshot;
  const after = JSON.parse(await readFile(afterFile, 'utf8')) as Snapshot;
  if (before.meta.today !== after.meta.today) say(`Note: taken for different days (${before.meta.today} / ${after.meta.today}); date-based figures may differ for that reason alone.`);
  const tables: string[] = [];
  diff(before.tables as unknown as Json, after.tables as unknown as Json, 'tables', tables);
  const figures: string[] = [];
  diff(before.users as unknown as Json, after.users as unknown as Json, 'users', figures);
  say(`Migrations: ${before.meta.lastMigration} → ${after.meta.lastMigration}`);
  say(`Table differences: ${tables.length}`);
  for (const line of tables) say(`  ${line}`);
  say(`Figure differences: ${figures.length}`);
  for (const line of figures.slice(0, 200)) say(`  ${line}`);
  if (figures.length > 200) say(`  … ${figures.length - 200} more`);
  return tables.length + figures.length === 0 ? 0 : 1;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'snapshot') {
    const source = option(args, '--source');
    const out = option(args, '--out');
    if (!source || !out) throw new Error('Usage: snapshot --source <PGlite folder> --out <file.json> [--today YYYY-MM-DD]');
    const today = (option(args, '--today') ?? todayOf()) as IsoDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`Invalid --today: ${today}`);
    const ignore = (option(args, '--ignore-columns') ?? '').split(',').map((c) => c.trim()).filter(Boolean);
    if (ignore.some((c) => !/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(c))) throw new Error(`Invalid --ignore-columns (table.column,…): ${ignore.join(',')}`);
    await snapshot(source, out, today, ignore);
    return 0;
  }
  if (command === 'compare' && args.length === 2) return compare(args[0]!, args[1]!);
  throw new Error('Usage: snapshot --source <dir> --out <file.json> [--today YYYY-MM-DD] | compare <before.json> <after.json>');
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(2);
  },
);
