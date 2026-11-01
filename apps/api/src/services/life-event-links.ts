/**
 * A transfer or expense a life event entry created (the user confirmed it in
 * the Life Events Planner): its money — amount, date, wallets, fee — is the
 * entry's, so it changes only from the planner (delete the entry there and
 * record it again). Its text and category may still change on its own page,
 * and deleting it there deletes the entry with it (foreign key).
 */
import { FinancialRuleError } from '@pfm/shared';
import type { Queryable } from '../db/client';

export async function assertNotLifeEventMoney(q: Queryable, kind: 'transfer' | 'expense', id: number, moneyChanged: boolean): Promise<void> {
  if (!moneyChanged) return;
  const { rows } = await q.query<{ name: string }>(
    `SELECT e.name FROM life_event_entries x JOIN life_events e ON e.id = x.event_id AND e.user_id = x.user_id WHERE ${kind === 'transfer' ? 'x.transfer_id' : 'x.expense_id'} = $1`,
    [id],
  );
  const name = rows[0]?.name;
  if (name === undefined) return;
  throw new FinancialRuleError(
    'LINKED_RECORD',
    kind === 'transfer'
      ? `هذا التحويل مسجل على مناسبة «${name}» في مخطط المناسبات — غيّر مبلغه أو تاريخه أو محفظتيه من هناك (احذف العملية وسجّلها من جديد)`
      : `هذا المصروف مسجل على مناسبة «${name}» في مخطط المناسبات — غيّر مبلغه أو تاريخه أو محفظته من هناك (احذف العملية وسجّلها من جديد)`,
  );
}
