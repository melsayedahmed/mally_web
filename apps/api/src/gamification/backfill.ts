/**
 * Historical XP, account by account, each in its own transaction (an account
 * that fails is reported and skipped; the others are unaffected). Dry run by
 * default — it only reports. Safe to repeat: every award uses the live key,
 * so a second run (or an award made meanwhile) adds nothing. It never touches
 * financial records, balances, achievements, challenges, leagues or
 * notifications.
 *
 * - backfillXpCoverage: the rules of migration 0066 (features added after the
 *   gamification launch) — xp_coverage_backfill().
 * - backfillXpPrices: the daily price XP of migration 0089 (a verified stock or
 *   gold price update, once per rule and day) and the XP milestones reached
 *   and never granted — xp_price_backfill().
 *
 * Needs the owner connection (the app role cannot call the functions).
 */
import type { Database } from '../db/client';

export interface XpBackfillRow {
  action: string;
  status: string;
  /** Price backfill only: the award days (one per rule and day; milestones: one each). */
  days?: number;
  records: number;
  xp: number;
}

export interface XpBackfillSummary {
  applied: boolean;
  accounts: number;
  accountsCredited: number;
  failed: number;
  /** Per action and outcome, summed over accounts. */
  rows: XpBackfillRow[];
  /** XP credited (or, in a dry run, that would be) per account id. */
  perAccount: Map<number, number>;
}

interface Options {
  apply?: boolean;
  onError?: (userId: number, err: unknown) => void;
}

async function run(db: Database, sql: string, { apply = false, onError }: Options): Promise<XpBackfillSummary> {
  const { rows: users } = await db.query<{ id: number }>('SELECT id FROM users ORDER BY id');
  const totals = new Map<string, XpBackfillRow>();
  const perAccount = new Map<number, number>();
  let failed = 0;
  for (const { id } of users) {
    try {
      const rows = await db.transaction(async (tx) => (await tx.query<XpBackfillRow>(sql, [id, apply])).rows);
      const xp = rows.reduce((s, r) => s + r.xp, 0);
      if (xp > 0) perAccount.set(id, xp);
      for (const r of rows) {
        const key = `${r.action}|${r.status}`;
        const t = totals.get(key) ?? { ...r, records: 0, xp: 0, ...(r.days === undefined ? {} : { days: 0 }) };
        t.records += r.records;
        t.xp += r.xp;
        if (r.days !== undefined) t.days = (t.days ?? 0) + r.days;
        totals.set(key, t);
      }
    } catch (err) {
      failed++;
      onError?.(id, err);
    }
  }
  return {
    applied: apply,
    accounts: users.length,
    accountsCredited: perAccount.size,
    failed,
    rows: [...totals.values()].sort((a, b) => a.action.localeCompare(b.action) || a.status.localeCompare(b.status)),
    perAccount,
  };
}

export function backfillXpCoverage(db: Database, options: Options = {}): Promise<XpBackfillSummary> {
  return run(db, 'SELECT action, status, records, xp FROM xp_coverage_backfill($1, $2)', options);
}

export function backfillXpPrices(db: Database, options: Options = {}): Promise<XpBackfillSummary> {
  return run(db, 'SELECT action, status, days, records, xp FROM xp_price_backfill($1, $2)', options);
}
