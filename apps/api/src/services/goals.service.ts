/**
 * Savings goals (packages/shared/src/goals.ts has the rules and figures).
 *
 * Money and wallets:
 * - a goal's linked wallet must be of the goal's currency, and not a credit card (its balance is a debt);
 * - an entry with a wallet moves real money as a wallet transfer between that
 *   wallet and the linked one (both of the goal's currency, checked here and
 *   by the database), recorded in the same transaction — never an expense or
 *   income; deleting the transfer anywhere deletes the entry with it;
 * - an entry without a wallet only records the saving: no balance changes;
 * - a withdrawal never takes more than is saved, and a transfer never takes
 *   more than its wallet holds;
 * - request_id: a retried submission returns the goal as it is, recording
 *   nothing twice.
 */
import {
  FinancialRuleError,
  GOAL_ACTIONS_BY_STATUS,
  type GoalAction,
  type GoalCreate,
  type GoalCurrencyTotals,
  type GoalDetail,
  type GoalEntry,
  type GoalEntryInput,
  type GoalItem,
  type GoalStatus,
  type GoalsOverview,
  type GoalUpdate,
  type IsoDate,
  Money,
  goalAcceptsContributions,
  goalFigures,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { assertWalletCurrency } from './currency.service';
import { requireWallet } from './guards';
import { createTransfer, deleteTransfer } from './transfer.service';
import { assertWalletCovers } from './wallet.service';

interface GoalRow {
  id: number;
  name: string;
  description: string | null;
  target_amount: string;
  currency: string;
  target_date: string | null;
  wallet_id: number | null;
  wallet_name: string | null;
  status: GoalStatus;
  completed_on: string | null;
  cancelled_on: string | null;
  start_date: string;
  created_at: Date;
}

interface EntryRow {
  id: number;
  goal_id: number;
  kind: 'contribution' | 'withdrawal';
  amount: string;
  date: string;
  notes: string | null;
  transfer_id: number | null;
  wallet_name: string | null;
  created_at: Date;
}

const GOAL_SELECT = `
  SELECT g.id, g.name, g.description, g.target_amount, g.currency, g.target_date::text AS target_date, g.wallet_id, w.name AS wallet_name,
         g.status, g.completed_on::text AS completed_on, g.cancelled_on::text AS cancelled_on,
         g.created_at::date::text AS start_date, g.created_at
    FROM financial_goals g
    LEFT JOIN wallets w ON w.id = g.wallet_id AND w.user_id = g.user_id`;

/** Entries in order (date, then as recorded), with the other wallet of their transfer. */
async function entriesOf(q: Queryable, goalIds: number[]): Promise<EntryRow[]> {
  if (!goalIds.length) return [];
  const { rows } = await q.query<EntryRow>(
    `SELECT e.id, e.goal_id, e.kind, e.amount, e.date::text AS date, e.notes, e.transfer_id,
            CASE WHEN e.kind = 'contribution' THEN fw.name ELSE tw.name END AS wallet_name, e.created_at
       FROM financial_goal_entries e
       LEFT JOIN wallet_transfers t ON t.id = e.transfer_id AND t.user_id = e.user_id
       LEFT JOIN wallets fw ON fw.id = t.from_wallet_id AND fw.user_id = t.user_id
       LEFT JOIN wallets tw ON tw.id = t.to_wallet_id AND tw.user_id = t.user_id
      WHERE e.goal_id = ANY($1::int[])
      ORDER BY e.date, e.id`,
    [goalIds],
  );
  return rows;
}

function toItem(g: GoalRow, entries: EntryRow[], today: IsoDate): GoalItem {
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    targetAmount: Money.of(g.target_amount).toString(),
    currency: g.currency.trim(),
    targetDate: g.target_date,
    walletId: g.wallet_id,
    walletName: g.wallet_name,
    status: g.status,
    completedOn: g.completed_on,
    cancelledOn: g.cancelled_on,
    entries: entries.length,
    createdAt: new Date(g.created_at).toISOString(),
    figures: goalFigures(
      { targetAmount: g.target_amount, targetDate: g.target_date, status: g.status, startDate: g.start_date },
      entries.map((e) => ({ kind: e.kind, amount: e.amount, date: e.date })),
      today,
    ),
  };
}

async function goalRow(q: Queryable, id: number, lock = false): Promise<GoalRow> {
  const { rows } = await q.query<GoalRow>(`${GOAL_SELECT} WHERE g.id = $1${lock ? ' FOR UPDATE OF g' : ''}`, [id]);
  if (!rows[0]) throw new NotFoundError('الهدف غير موجود');
  return rows[0];
}

export async function overview(q: Queryable, today: IsoDate): Promise<GoalsOverview> {
  const { rows } = await q.query<GoalRow>(
    `${GOAL_SELECT} ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, g.target_date NULLS LAST, g.id`,
  );
  const entries = await entriesOf(q, rows.map((g) => g.id));
  const goals = rows.map((g) => toItem(g, entries.filter((e) => e.goal_id === g.id), today));
  // Per currency, open goals only (active and paused): never added across currencies.
  const totals = new Map<string, GoalCurrencyTotals>();
  for (const g of goals) {
    if (g.status !== 'active' && g.status !== 'paused') continue;
    const tot = totals.get(g.currency) ?? { currency: g.currency, target: '0.00', saved: '0.00', remaining: '0.00', goals: 0 };
    totals.set(g.currency, {
      currency: g.currency,
      target: Money.of(tot.target).plus(g.targetAmount).toString(),
      saved: Money.of(tot.saved).plus(g.figures.saved).toString(),
      remaining: Money.of(tot.remaining).plus(g.figures.remaining).toString(),
      goals: tot.goals + 1,
    });
  }
  return { today, goals, totals: [...totals.values()] };
}

export async function getGoal(q: Queryable, id: number, today: IsoDate): Promise<GoalDetail> {
  const g = await goalRow(q, id);
  const entries = await entriesOf(q, [id]);
  let running = Money.zero();
  const history: GoalEntry[] = entries.map((e) => {
    running = e.kind === 'contribution' ? running.plus(e.amount) : running.minus(e.amount);
    return {
      id: e.id,
      kind: e.kind,
      amount: Money.of(e.amount).toString(),
      date: e.date,
      notes: e.notes,
      transferId: e.transfer_id,
      walletName: e.wallet_name,
      savedAfter: running.toString(),
      createdAt: new Date(e.created_at).toISOString(),
    };
  });
  return { ...toItem(g, entries, today), history: history.reverse() };
}

/** The goal's currency is one the account can keep money in, and its wallet (if any) is of that currency. */
async function checkFields(q: Queryable, input: GoalCreate | GoalUpdate, keepWalletId: number | null = null): Promise<void> {
  await assertWalletCurrency(q, input.currency);
  if (input.walletId === null) return;
  // A wallet already linked may stay linked even if archived since; a new link must be usable.
  const wallet =
    input.walletId === keepWalletId
      ? (await q.query<{ name: string; currency: string; type: string }>('SELECT name, currency, type FROM wallets WHERE id = $1', [input.walletId])).rows[0]
      : await requireWallet(q, input.walletId, undefined, 'المحفظة', { currency: 'any' });
  if (!wallet) throw new FinancialRuleError('INVALID_REFERENCE', 'المحفظة المحددة غير موجودة', { field: 'walletId' });
  // A card's balance is what is owed on it: savings are never kept there.
  if (wallet.type === 'card') throw new FinancialRuleError('INVALID_INPUT', `«${wallet.name}» بطاقة ائتمان — لا تُحفظ مدخرات الهدف في بطاقة؛ اختر محفظة أو حساباً`, { field: 'walletId' });
  if (wallet.currency.trim() !== input.currency) {
    throw new FinancialRuleError('CURRENCY_MISMATCH', `«${wallet.name}» بعملة ${wallet.currency.trim()} والهدف بعملة ${input.currency} — اختر محفظة بعملة الهدف`, { field: 'walletId' });
  }
}

export function createGoal(db: Database, input: GoalCreate, today: IsoDate): Promise<GoalDetail> {
  return db.transaction(async (tx) => {
    await checkFields(tx, input);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO financial_goals (name, description, target_amount, currency, target_date, wallet_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [input.name, input.description, input.targetAmount, input.currency, input.targetDate, input.walletId],
    );
    return getGoal(tx, rows[0]!.id, today);
  });
}

export function updateGoal(db: Database, id: number, input: GoalUpdate, today: IsoDate): Promise<GoalDetail> {
  return db.transaction(async (tx) => {
    const g = await goalRow(tx, id, true);
    await checkFields(tx, input, g.wallet_id);
    if (input.currency !== g.currency.trim()) {
      const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM financial_goal_entries WHERE goal_id = $1', [id]);
      if (rows[0]!.n > 0) throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير عملة هدف له إيداعات أو سحوبات مسجلة', { field: 'currency' });
    }
    await tx.query(`UPDATE financial_goals SET name = $2, description = $3, target_amount = $4, currency = $5, target_date = $6, wallet_id = $7 WHERE id = $1`, [
      id,
      input.name,
      input.description,
      input.targetAmount,
      input.currency,
      input.targetDate,
      input.walletId,
    ]);
    return getGoal(tx, id, today);
  });
}

const NEXT_STATUS: Record<GoalAction, GoalStatus> = { pause: 'paused', resume: 'active', complete: 'completed', cancel: 'cancelled', reopen: 'active' };

export function setGoalStatus(db: Database, id: number, action: GoalAction, today: IsoDate): Promise<GoalDetail> {
  return db.transaction(async (tx) => {
    const g = await goalRow(tx, id, true);
    if (!GOAL_ACTIONS_BY_STATUS[g.status].includes(action)) throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تنفيذ هذا الإجراء على الهدف في حالته الحالية', { status: g.status });
    const status = NEXT_STATUS[action];
    await tx.query(
      `UPDATE financial_goals SET status = $2,
              completed_on = CASE WHEN $2 = 'completed' THEN $3::date END,
              cancelled_on = CASE WHEN $2 = 'cancelled' THEN $3::date END
        WHERE id = $1`,
      [id, status, today],
    );
    return getGoal(tx, id, today);
  });
}

/** Only a goal with no history is deleted; one with entries is cancelled instead (its history stays). */
export function deleteGoal(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    await goalRow(tx, id, true);
    const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM financial_goal_entries WHERE goal_id = $1', [id]);
    if (rows[0]!.n > 0) throw new FinancialRuleError('LINKED_RECORD', 'للهدف إيداعات أو سحوبات مسجلة — ألغِه بدلاً من حذفه ليبقى سجله');
    await tx.query('DELETE FROM financial_goals WHERE id = $1', [id]);
  });
}

async function savedOf(q: Queryable, goalId: number): Promise<Money> {
  const { rows } = await q.query<{ saved: string }>(
    `SELECT coalesce(sum(CASE WHEN kind = 'contribution' THEN amount ELSE -amount END), 0)::numeric(20,2)::text AS saved FROM financial_goal_entries WHERE goal_id = $1`,
    [goalId],
  );
  return Money.of(rows[0]!.saved);
}

export function addEntry(db: Database, id: number, input: GoalEntryInput, today: IsoDate): Promise<GoalDetail> {
  return db.transaction(async (tx) => {
    // A retry of a submission already recorded: nothing more happens.
    const { rows: done } = await tx.query<{ goal_id: number }>('SELECT goal_id FROM financial_goal_entries WHERE request_id = $1', [input.requestId]);
    if (done[0]) {
      if (done[0].goal_id !== id) throw new FinancialRuleError('DUPLICATE', 'هذه العملية مسجلة بالفعل على هدف آخر');
      return getGoal(tx, id, today);
    }
    const g = await goalRow(tx, id, true);
    if (input.date > today) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تسجيل إيداع أو سحب بتاريخ في المستقبل', { field: 'date' });
    if (input.kind === 'contribution' && !goalAcceptsContributions(g.status)) {
      throw new FinancialRuleError('INVALID_STATE', g.status === 'paused' ? 'الهدف متوقف مؤقتاً — استأنفه أولاً لتضيف إليه' : 'الهدف مغلق — أعد فتحه أولاً لتضيف إليه');
    }
    if (input.kind === 'withdrawal') {
      const saved = await savedOf(tx, id);
      if (Money.of(input.amount).gt(saved)) throw new FinancialRuleError('OVERPAYMENT', 'المبلغ أكبر مما ادخرته لهذا الهدف', { field: 'amount', saved: saved.toString() });
    }

    let transferId: number | null = null;
    if (input.walletId !== null) {
      if (g.wallet_id === null) throw new FinancialRuleError('INVALID_INPUT', 'اربط الهدف بمحفظة أولاً لتنقل المال إليها أو منها', { field: 'walletId' });
      if (input.walletId === g.wallet_id) throw new FinancialRuleError('SAME_WALLET_TRANSFER', 'اختر محفظة غير محفظة الهدف', { field: 'walletId' });
      const goalWallet = await requireWallet(tx, g.wallet_id, input.date, 'محفظة الهدف', { currency: 'any', incoming: input.kind === 'contribution' });
      const other = await requireWallet(tx, input.walletId, input.date, 'المحفظة', { currency: 'any', incoming: input.kind === 'withdrawal' });
      for (const w of [goalWallet, other]) {
        if (w.currency !== g.currency.trim()) {
          throw new FinancialRuleError('CURRENCY_MISMATCH', `«${w.name}» بعملة ${w.currency} والهدف بعملة ${g.currency.trim()} — لا يُنقل مال بين عملتين هنا دون سعر صرف؛ حوّله أولاً من صفحة التحويلات`, {
            field: 'walletId',
          });
        }
      }
      const [from, to] = input.kind === 'contribution' ? [other, goalWallet] : [goalWallet, other];
      await assertWalletCovers(tx, from, input.amount, 'المبلغ');
      const notes = `${input.kind === 'contribution' ? 'ادخار لهدف' : 'سحب من هدف'} «${g.name}»${input.notes ? ` — ${input.notes}` : ''}`;
      transferId = (await createTransfer(db, { date: input.date, amount: input.amount, fromWalletId: from.id, toWalletId: to.id, notes, applyFee: false })).id;
    }
    await tx.query(`INSERT INTO financial_goal_entries (goal_id, kind, amount, date, notes, transfer_id, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      id,
      input.kind,
      input.amount,
      input.date,
      input.notes,
      transferId,
      input.requestId,
    ]);
    return getGoal(tx, id, today);
  });
}

/**
 * Correct a mistaken entry: it goes, and the wallet transfer it recorded with
 * it (the wallets go back to where they were). Refused when what is left
 * would fall below zero (a later withdrawal relies on it).
 */
export function deleteEntry(db: Database, goalId: number, entryId: number, today: IsoDate): Promise<GoalDetail> {
  return db.transaction(async (tx) => {
    await goalRow(tx, goalId, true);
    const { rows } = await tx.query<{ kind: string; amount: string; transfer_id: number | null }>('SELECT kind, amount, transfer_id FROM financial_goal_entries WHERE id = $1 AND goal_id = $2', [entryId, goalId]);
    const e = rows[0];
    if (!e) throw new NotFoundError('العملية غير موجودة');
    if (e.kind === 'contribution') {
      // Every running total after it drops by its amount: none may go below zero.
      const { rows: low } = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (
           SELECT sum(CASE WHEN kind = 'contribution' THEN amount ELSE -amount END) OVER (ORDER BY date, id) AS running, id, date
             FROM financial_goal_entries WHERE goal_id = $1
         ) r
         WHERE (r.date, r.id) >= (SELECT date, id FROM financial_goal_entries WHERE id = $2) AND r.running < $3`,
        [goalId, entryId, e.amount],
      );
      if (low[0]!.n > 0) throw new FinancialRuleError('LINKED_RECORD', 'لا يمكن حذف هذا الإيداع لأن سحباً لاحقاً يعتمد عليه — احذف السحب أولاً');
    }
    // The transfer's deletion removes the entry with it (foreign key); one recorded only is removed directly.
    if (e.transfer_id !== null) await deleteTransfer(db, e.transfer_id);
    else await tx.query('DELETE FROM financial_goal_entries WHERE id = $1', [entryId]);
    return getGoal(tx, goalId, today);
  });
}

/** Target dates of open goals between two dates — for the financial calendar. */
export async function targetDatesBetween(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate): Promise<GoalItem[]> {
  const { rows } = await q.query<GoalRow>(`${GOAL_SELECT} WHERE g.status IN ('active', 'paused') AND g.target_date BETWEEN $1 AND $2 ORDER BY g.target_date, g.id`, [from, to]);
  const entries = await entriesOf(q, rows.map((g) => g.id));
  return rows.map((g) => toItem(g, entries.filter((e) => e.goal_id === g.id), today));
}
