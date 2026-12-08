/**
 * Refunds of an expense (P1·S10). See @pfm/shared expense-refunds for the rules. A refund is a wallet movement
 * ('expense_refund', +1) and a negative line of spending (expense_spending) in its expense's category on its own
 * day; income never counts it. Every check runs with the expense row locked, so two refunds sent together never
 * exceed it.
 */
import {
  type ExpenseRefund,
  type ExpenseRefunds,
  FinancialRuleError,
  Money,
  REFUND_PROBLEM_MESSAGES,
  type RefundCreate,
  formatMoney,
  refundProblem,
  refundRemaining,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { mapRow } from '../lib/rows';
import { hasRefunds } from '../repositories/spending.repo';
import { requireWallet } from './guards';
import { requireInstrumentFor } from './instruments.service';

interface ExpenseRow {
  id: number;
  date: string;
  amount: string;
  wallet_id: number;
  currency: string;
  card: boolean;
  /** Why it is not ordinary spending (a fee, installment, association…), else null. */
  link: string | null;
  system_category: boolean;
}

/** The expense with what decides whether it can be refunded; locked for the rest of the transaction when asked. */
async function expenseFor(q: Queryable, expenseId: number, lock = false): Promise<ExpenseRow> {
  if (lock) await q.query('SELECT id FROM expense_transactions WHERE id = $1 FOR UPDATE', [expenseId]);
  const { rows } = await q.query<ExpenseRow>(
    `SELECT e.id, e.date::text AS date, e.amount::text AS amount, e.wallet_id, btrim(w.currency) AS currency,
            EXISTS (SELECT 1 FROM credit_cards c WHERE c.wallet_id = e.wallet_id) AS card,
            c.is_system AS system_category,
            CASE WHEN e.transfer_id IS NOT NULL THEN 'transfer'
                 WHEN e.fee_for_expense_id IS NOT NULL THEN 'expense_fee'
                 WHEN EXISTS (SELECT 1 FROM association_payments a WHERE a.expense_transaction_id = e.id) THEN 'association'
                 WHEN EXISTS (SELECT 1 FROM credit_card_installment_plans p WHERE e.id IN (p.purchase_expense_id, p.interest_expense_id, p.fees_expense_id)) THEN 'installment_plan'
                 WHEN EXISTS (SELECT 1 FROM debt_repayments r WHERE r.cost_expense_id = e.id) THEN 'debt'
                 WHEN EXISTS (SELECT 1 FROM asset_payments x WHERE x.cost_expense_id = e.id) THEN 'asset' END AS link
       FROM expense_transactions e JOIN wallets w ON w.id = e.wallet_id JOIN expense_categories c ON c.id = e.category_id
      WHERE e.id = $1`,
    [expenseId],
  );
  if (!rows[0]) throw new NotFoundError('المصروف غير موجود');
  return rows[0];
}

/** Why an expense can't take a refund (null when it can). */
function notRefundable(e: ExpenseRow): string | null {
  if (e.card) return 'مشتريات البطاقة الائتمانية تُصحَّح من صفحة البطاقة (رصيد دائن على الكشف)، وليس باسترداد';
  if (e.link || e.system_category) return 'الاسترداد للمصروفات العادية فقط؛ هذا المصروف يُدار من شاشته الأصلية';
  return null;
}

const SELECT = `SELECT r.id, r.expense_id, r.wallet_id, w.name AS wallet_name, btrim(w.currency) AS currency, r.date, r.amount, r.instrument_id,
  pi.name AS instrument_name, r.notes, r.created_at
  FROM expense_refunds r JOIN wallets w ON w.id = r.wallet_id LEFT JOIN payment_instruments pi ON pi.id = r.instrument_id`;
const toRefund = (row: Record<string, unknown>): ExpenseRefund => {
  const r = mapRow<ExpenseRefund>(row);
  return { ...r, amount: Money.of(r.amount).toString(), instrumentId: r.instrumentId ?? null, instrumentName: r.instrumentName ?? null, notes: r.notes ?? null };
};

async function refundedOf(q: Queryable, expenseId: number): Promise<string> {
  const { rows } = await q.query<{ total: string }>('SELECT coalesce(sum(amount), 0)::numeric(20,2)::text AS total FROM expense_refunds WHERE expense_id = $1', [expenseId]);
  return rows[0]!.total;
}

export async function listRefunds(q: Queryable, expenseId: number): Promise<ExpenseRefunds> {
  const e = await expenseFor(q, expenseId);
  const { rows } = await q.query(`${SELECT} WHERE r.expense_id = $1 ORDER BY r.date, r.id`, [expenseId]);
  const refunds = rows.map(toRefund);
  const refunded = Money.sum(refunds.map((r) => r.amount)).toString();
  return { expenseId, expenseAmount: Money.of(e.amount).toString(), refunded, remaining: refundRemaining(e.amount, refunded), notRefundable: notRefundable(e), refunds };
}

export async function getRefund(q: Queryable, id: number): Promise<ExpenseRefund> {
  const { rows } = await q.query(`${SELECT} WHERE r.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الاسترداد غير موجود');
  return toRefund(rows[0]);
}

export function createRefund(db: Database, expenseId: number, input: RefundCreate): Promise<ExpenseRefund> {
  return db.transaction(async (tx) => {
    // A retry of a request already recorded returns that refund as it is.
    if (input.requestId) {
      const { rows } = await tx.query<{ id: number }>('SELECT id FROM expense_refunds WHERE request_id = $1', [input.requestId]);
      if (rows[0]) return getRefund(tx, rows[0].id);
    }
    const e = await expenseFor(tx, expenseId, true);
    const reason = notRefundable(e);
    if (reason) throw new FinancialRuleError('LINKED_RECORD', reason);
    const wallet = await requireWallet(tx, input.walletId ?? e.wallet_id, input.date, 'المحفظة', { currency: 'any' });
    if (wallet.isCreditCard) throw new FinancialRuleError('INVALID_INPUT', 'الاسترداد يدخل محفظة فلوس، وليس بطاقة ائتمانية', { field: 'walletId' });
    if (wallet.currency.trim() !== e.currency) {
      throw new FinancialRuleError('CURRENCY_MISMATCH', `الاسترداد يكون بعملة المصروف (${e.currency})، و«${wallet.name}» بعملة ${wallet.currency.trim()}`, { field: 'walletId' });
    }
    const refunded = await refundedOf(tx, expenseId);
    const problem = refundProblem({ expenseAmount: e.amount, expenseDate: e.date, refunded, amount: input.amount, date: input.date });
    if (problem === 'over') {
      const left = formatMoney(refundRemaining(e.amount, refunded), { currency: e.currency });
      throw new FinancialRuleError('OVERPAYMENT', `${REFUND_PROBLEM_MESSAGES.over} — المتبقي ${left}`, { field: 'amount', remaining: refundRemaining(e.amount, refunded) });
    }
    if (problem) throw new FinancialRuleError('INVALID_INPUT', REFUND_PROBLEM_MESSAGES[problem], { field: 'date' });
    if (input.instrumentId) await requireInstrumentFor(tx, input.instrumentId, wallet);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO expense_refunds (expense_id, wallet_id, date, amount, instrument_id, notes, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING RETURNING id`,
      [expenseId, wallet.id, input.date, input.amount, input.instrumentId ?? null, input.notes ?? null, input.requestId ?? null],
    );
    const id = rows[0]?.id ?? (await tx.query<{ id: number }>('SELECT id FROM expense_refunds WHERE request_id = $1', [input.requestId])).rows[0]!.id;
    return getRefund(tx, id);
  });
}

export function deleteRefund(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query('DELETE FROM expense_refunds WHERE id = $1 RETURNING id', [id]);
    if (!rows.length) throw new NotFoundError('الاسترداد غير موجود');
  });
}

/**
 * An expense with refunds: never deleted (its refunds first), its amount never below what was refunded, its date
 * never after its first refund, and never moved to a credit card. Nothing to check on a database before 0133.
 */
export async function assertExpenseKeepsRefunds(q: Queryable, expense: { id: number; amount: string; date: string }, change: { delete?: boolean; amount?: string; date?: string; walletId?: number }): Promise<void> {
  if (!(await hasRefunds(q))) return;
  const { rows } = await q.query<{ n: number; total: string; first: string | null }>(
    'SELECT count(*)::int AS n, coalesce(sum(amount), 0)::numeric(20,2)::text AS total, min(date)::text AS first FROM expense_refunds WHERE expense_id = $1',
    [expense.id],
  );
  const { n, total, first } = rows[0]!;
  if (n === 0) return;
  if (change.delete) throw new FinancialRuleError('LINKED_RECORD', `على المصروف ده ${n === 1 ? 'استرداد' : `${n} استردادات`} — احذفها الأول`);
  if (change.amount !== undefined && Money.of(change.amount).compare(total) < 0) {
    throw new FinancialRuleError('INVALID_INPUT', `مبلغ المصروف لا يقل عن المسترد منه (${Money.of(total).toString()})`, { field: 'amount' });
  }
  if (change.date !== undefined && first && change.date > first) {
    throw new FinancialRuleError('INVALID_INPUT', `تاريخ المصروف لا يكون بعد أول استرداد له (${first})`, { field: 'date' });
  }
  if (change.walletId !== undefined) {
    const { rows: card } = await q.query('SELECT 1 FROM credit_cards WHERE wallet_id = $1', [change.walletId]);
    if (card.length) throw new FinancialRuleError('INVALID_INPUT', 'مصروف عليه استرداد لا يُنقل إلى بطاقة ائتمانية', { field: 'walletId' });
  }
}
