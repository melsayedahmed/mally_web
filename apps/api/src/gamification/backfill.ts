/**
 * Historical XP for the rules of migration 0066 (features added after the
 * gamification launch): runs xp_coverage_backfill() for every account, each
 * in its own transaction (an account that fails is reported and skipped; the
 * others are unaffected). Dry run by default — it only reports. Safe to
 * repeat: every award uses the live key, so a second run (or an award made
 * meanwhile) adds nothing. It never touches financial records, balances,
 * achievements, challenges, leagues or notifications.
 *
 * Needs the owner connection (the app role cannot call the function).
 */
import type { Database } from '../db/client';

export interface XpBackfillRow {
  action: string;
  status: string;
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

export async function backfillXpCoverage(
  db: Database,
  { apply = false, onError }: { apply?: boolean; onError?: (userId: number, err: unknown) => void } = {},
): Promise<XpBackfillSummary> {
  const { rows: users } = await db.query<{ id: number }>('SELECT id FROM users ORDER BY id');
  const totals = new Map<string, XpBackfillRow>();
  const perAccount = new Map<number, number>();
  let failed = 0;
  for (const { id } of users) {
    try {
      const rows = await db.transaction(
        async (tx) => (await tx.query<XpBackfillRow>('SELECT action, status, records, xp FROM xp_coverage_backfill($1, $2)', [id, apply])).rows,
      );
      const xp = rows.reduce((s, r) => s + r.xp, 0);
      if (xp > 0) perAccount.set(id, xp);
      for (const r of rows) {
        const key = `${r.action}|${r.status}`;
        const t = totals.get(key) ?? { action: r.action, status: r.status, records: 0, xp: 0 };
        t.records += r.records;
        t.xp += r.xp;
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
