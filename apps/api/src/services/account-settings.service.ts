/**
 * The account's settings: ledger currency, interface language, numbering,
 * payday.
 *
 * Currency: every amount of the account is a number in its ledger currency
 * (amounts carry no currency of their own), so changing the currency of an
 * account that has amounts would silently change what they mean (1,000 EGP
 * would read as 1,000 USD). It can therefore be changed only while the
 * account holds no amount at all — no row of its own with a non-zero money
 * value in any table (found from the schema, so a new feature's table is
 * covered without a list to maintain) — and only to a circulating ISO 4217
 * currency with two decimals (the ledger keeps exactly two). Every existing
 * account stays EGP unless its owner, with an empty account, chooses another.
 */
import { FinancialRuleError, type SettingsUpdateInput, currencyInfo } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import * as ref from '../repositories/reference.repo';

let moneyTables: { table: string; columns: string[] }[] | null = null;

/** The account's own tables that hold money (a user_id and a two-decimal numeric column). */
async function amountTables(q: Queryable) {
  if (!moneyTables) {
    const { rows } = await q.query<{ t: string; cols: string[] }>(
      `SELECT c.table_name AS t, array_agg(c.column_name::text ORDER BY c.column_name) AS cols
         FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.data_type = 'numeric' AND c.numeric_scale = 2
          AND EXISTS (SELECT 1 FROM information_schema.columns u
                       WHERE u.table_schema = 'public' AND u.table_name = c.table_name AND u.column_name = 'user_id')
          AND EXISTS (SELECT 1 FROM information_schema.tables tb
                       WHERE tb.table_schema = 'public' AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE')
        GROUP BY 1 ORDER BY 1`,
    );
    moneyTables = rows.map((r) => ({ table: r.t, columns: r.cols }));
  }
  return moneyTables;
}

/** Whether the account (the request's user, through Row Level Security) has any amount recorded anywhere. */
export async function hasFinancialRecords(q: Queryable): Promise<boolean> {
  const tables = await amountTables(q);
  if (!tables.length) return false;
  const quote = (id: string) => `"${id.replace(/"/g, '""')}"`;
  const sql = tables
    .map((t) => `EXISTS (SELECT 1 FROM ${quote(t.table)} WHERE ${t.columns.map((c) => `coalesce(${quote(c)}, 0) <> 0`).join(' OR ')})`)
    .join(' OR ');
  const { rows } = await q.query<{ any: boolean }>(`SELECT (${sql}) AS any`);
  return rows[0]!.any;
}

/** Why the currency can't change now (null when it can): amounts recorded, or stock-market portfolios. */
async function currencyLock(q: Queryable): Promise<'records' | 'stocks' | null> {
  const { rows } = await q.query<{ any: boolean }>('SELECT EXISTS (SELECT 1 FROM investment_portfolios) AS any');
  if (rows[0]!.any) return 'stocks';
  return (await hasFinancialRecords(q)) ? 'records' : null;
}

/** The settings, and whether the currency can still be chosen. */
export async function getSettingsView(db: Database) {
  return db.transaction(async (tx) => ({ ...(await ref.getSettings(tx)), currencyLock: await currencyLock(tx) }));
}

export function updateSettings(db: Database, patch: SettingsUpdateInput) {
  return db.transaction(async (tx) => {
    const current = await ref.getSettings(tx);
    if (patch.currencyCode !== undefined && patch.currencyCode !== current.currencyCode) {
      const info = currencyInfo(patch.currencyCode);
      if (!info) throw new FinancialRuleError('INVALID_INPUT', 'عملة غير معروفة', { field: 'currencyCode' });
      if (!info.ledger) {
        throw new FinancialRuleError(
          'INVALID_INPUT',
          info.ledgerBlock === 'digits'
            ? `لا يمكن استخدام ${info.names.ar} عملةً للحساب: الحساب يحفظ كل مبلغ بخانتين عشريتين، و${info.names.ar} ${info.digits === 0 ? 'بلا كسور' : `بـ ${info.digits} خانات عشرية`}`
            : `${info.names.ar} ليست عملة متداولة ولا يمكن أن تكون عملة الحساب`,
          { field: 'currencyCode' },
        );
      }
      const { rows: stocks } = await tx.query<{ any: boolean }>('SELECT EXISTS (SELECT 1 FROM investment_portfolios) AS any');
      if (stocks[0]!.any) {
        throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تغيير عملة الحساب ولديه محافظ في البورصة المصرية (بالجنيه المصري).', { field: 'currencyCode' });
      }
      if (await hasFinancialRecords(tx)) {
        throw new FinancialRuleError(
          'INVALID_INPUT',
          'لا يمكن تغيير عملة حساب فيه مبالغ مسجلة: كل مبلغ محفوظ بعملة الحساب الحالية، وتغييرها سيغيّر معنى كل المبالغ دون تحويل. العملة تُختار لحساب جديد قبل تسجيل أي مبلغ.',
          { field: 'currencyCode' },
        );
      }
      // The wallets kept in the old main currency (the starter ones) follow it; they hold no amount.
      await tx.query('UPDATE wallets SET currency = $1 WHERE currency = $2', [patch.currencyCode, current.currencyCode]);
    }
    return ref.updateSettings(tx, patch);
  });
}
