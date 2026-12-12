/**
 * Where spending is read from (P1·S10). Reports, budgets and summaries count spending as expenses less refunds, in
 * the refund's own month and its expense's category: the expense_spending view (migration 0133). On a database
 * before 0133 (the API tests build such databases) there are no refunds, and spending is the expenses themselves.
 * Both have id, user_id, date, amount, wallet_id, category_id and created_at; an expense's amount is > 0 and a
 * refund's < 0, so records are counted with `amount > 0`. Lists of records keep reading the expenses themselves.
 */
import { readMemo } from '../lib/read-memo';
import type { Queryable } from '../db/client';

export async function spendingSource(q: Queryable): Promise<'expense_spending' | 'expense_transactions'> {
  const { rows } = await readMemo('spendingSource', () => q.query<{ ok: boolean }>(`SELECT to_regclass('expense_spending') IS NOT NULL AS ok`));
  return rows[0]!.ok ? 'expense_spending' : 'expense_transactions';
}

/** Whether refunds can exist (migration 0133 applied). */
export async function hasRefunds(q: Queryable): Promise<boolean> {
  const { rows } = await readMemo('hasRefunds', () => q.query<{ ok: boolean }>(`SELECT to_regclass('expense_refunds') IS NOT NULL AS ok`));
  return rows[0]!.ok;
}
