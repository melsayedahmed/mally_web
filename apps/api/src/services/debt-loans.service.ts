/**
 * Installment loans (قرض بالتقسيط) — the debts service's installment side.
 *
 * Accounting (the existing debts and card plans' conventions, no second system):
 * - Receiving the loan is the debt's principal: into the receiving wallet once
 *   (or recorded only, when the money moved before) — never income.
 * - Each actual payment is ONE debt repayment, recorded once (requestId makes a
 *   retry return it): its `amount` is the principal it repays (the liability
 *   and the wallet movement, never a consumption expense); the interest and
 *   fees it pays are one linked expense under «فوائد ورسوم التقسيط» on the same
 *   wallet and date (a real cost of borrowing, counted as the card plans'
 *   interest is). The wallet loses exactly what was paid: principal + costs.
 * - A payment covers installments oldest first (fees → interest → principal);
 *   which installment it paid is recorded part by part (allocations).
 * - A payment may have no wallet (recorded without wallet impact, e.g. paid
 *   before the loan was entered): it pays installments, and moves no wallet
 *   and creates no expense.
 * - Each payment keeps its own allocation (which installment, how much of its
 *   principal / interest / fees), so any payment can be corrected or removed
 *   on its own; other payments are never recomputed. A correction either lets
 *   the wallet follow it ("apply": its one transaction adjusted, created once
 *   or removed) or leaves the wallet transaction as it is ("keep"). Terms change only while
 *   nothing is paid (the schedule is rebuilt); later, only installments no
 *   payment touched can be edited (date, interest, fees) — principal never,
 *   so the schedule always repays exactly the principal.
 */
import {
  type DebtCreate,
  FinancialRuleError,
  INSTALLMENT_COSTS_CATEGORY_NAME,
  type IsoDate,
  type LoanInstallmentItem,
  type LoanPosition,
  type LoanTermsData,
  Money,
  type MoneyString,
  allocateLoanPayment,
  allocateToInstallment,
  buildLoanSchedule,
  lineRemaining,
  loanInstallmentStatus,
  loanSettlementQuote,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as loans from '../repositories/debt-loans.repo';
import type { LineRow } from '../repositories/debt-loans.repo';
import { findNameConflict, getSystemCategory } from '../repositories/reference.repo';
import * as tx from '../repositories/transactions.repo';

/** The schedule for a loan's terms (the engine says which term is missing). */
export function scheduleFor(principal: string, startDate: IsoDate, terms: LoanTermsData) {
  return buildLoanSchedule({ ...terms, principal, startDate });
}

export async function writeSchedule(q: Queryable, debtId: number, principal: string, startDate: IsoDate, terms: LoanTermsData): Promise<void> {
  const schedule = scheduleFor(principal, startDate, terms);
  await loans.deleteLines(q, debtId);
  await loans.insertLines(q, debtId, schedule.lines);
  await loans.syncDueDate(q, debtId);
}

/** The category of loan interest and fees: the card plans' («فوائد ورسوم التقسيط»), created once per account. */
async function costsCategory(q: Queryable): Promise<number> {
  const system = await getSystemCategory(q, INSTALLMENT_COSTS_CATEGORY_NAME);
  if (system) return system.id;
  const existing = await findNameConflict(q, 'expense_categories', INSTALLMENT_COSTS_CATEGORY_NAME, { includeArchived: false });
  if (existing) return existing.id;
  await q.query(`INSERT INTO expense_categories (name, kind, color, is_system, sort_order) VALUES ($1, 'other', '#64748b', true, 905) ON CONFLICT DO NOTHING`, [
    INSTALLMENT_COSTS_CATEGORY_NAME,
  ]);
  return (await getSystemCategory(q, INSTALLMENT_COSTS_CATEGORY_NAME))!.id;
}

/** A new interest / fees expense for a payment's wallet (the card plans' category). */
async function insertCostExpense(q: Queryable, cost: Money, e: { date: IsoDate; walletId: number; lender: string }): Promise<number> {
  const { id } = await tx.insertExpenseOnce(q, {
    date: e.date,
    amount: cost.toString(),
    walletId: e.walletId,
    categoryId: await costsCategory(q),
    description: `فوائد ورسوم قرض — ${e.lender}`,
    notes: null,
    applyFee: false,
    feeAmount: '0.00',
    feeRule: null,
    requestId: null,
  });
  return id;
}

// ---------------------------------------------------------------- the loan side of a payment

/**
 * Allocate a loan payment (its own earlier allocations already removed): to the
 * chosen installment (its split, or fees → interest → principal), else to the
 * oldest installments first. Other payments' allocations are never touched.
 * Stores the principal / interest / fees it paid. The wallet side is separate.
 */
export async function allocatePayment(
  q: Queryable,
  debtId: number,
  repaymentId: number,
  p: { amount: string; installmentId?: number | null; split?: { principal: string; interest: string; fees: string } | null },
): Promise<void> {
  const lines = await loans.lines(q, [debtId], true);
  let split;
  if (p.installmentId) {
    const line = lines.find((l) => l.id === p.installmentId);
    if (!line) throw new NotFoundError('القسط غير موجود');
    split = allocateToInstallment(line, p.amount, p.split);
  } else {
    split = allocateLoanPayment(lines, p.amount);
  }
  await q.query('UPDATE debt_repayments SET amount = $2, interest_paid = $3, fees_paid = $4 WHERE id = $1', [repaymentId, split.principal, split.interest, split.fees]);
  await loans.insertAllocations(q, repaymentId, split.allocations);
}

/** Everything a recorded payment paid: its principal + interest + fees. */
export async function paymentTotal(q: Queryable, repaymentId: number, principal: string): Promise<Money> {
  const c = await loans.repaymentCosts(q, repaymentId);
  return Money.of(principal).plus(c.interestPaid).plus(c.feesPaid);
}

/** The installment a payment paid, when it paid exactly one (kept when its amount is corrected). */
export async function singleInstallmentOf(q: Queryable, repaymentId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT installment_id AS id FROM debt_repayment_allocations WHERE repayment_id = $1', [repaymentId]);
  return rows.length === 1 ? rows[0]!.id : null;
}

/** A payment's allocations go (before it is re-allocated or removed). */
export async function releaseAllocations(q: Queryable, repaymentId: number): Promise<void> {
  await loans.deleteAllocations(q, repaymentId);
}

// ---------------------------------------------------------------- the wallet side of a payment

interface PaymentRow {
  amount: string;
  date: IsoDate;
  wallet_id: number | null;
  wallet_amount: string | null;
  interest_paid: string;
  fees_paid: string;
  cost_expense_id: number | null;
}

async function paymentRow(q: Queryable, id: number): Promise<PaymentRow> {
  const { rows } = await q.query<PaymentRow>('SELECT amount, date::text AS date, wallet_id, wallet_amount, interest_paid, fees_paid, cost_expense_id FROM debt_repayments WHERE id = $1', [id]);
  return rows[0]!;
}

/**
 * "Apply" — the wallet follows the payment: with a wallet, its one principal
 * movement (derived from the payment) and its one interest / fees expense are
 * set to the payment's figures — adjusted in place, created once, never
 * duplicated; without a wallet, both are removed. Any frozen wallet figures
 * from an earlier "keep" correction are released.
 */
export async function applyWallet(q: Queryable, repaymentId: number, walletId: number | null, lender: string): Promise<void> {
  const r = await paymentRow(q, repaymentId);
  const cost = Money.of(r.interest_paid).plus(r.fees_paid);
  let costId: number | null = r.cost_expense_id;
  let drop: number | null = null;
  if (walletId !== null && cost.isPositive()) {
    if (costId !== null) {
      await q.query('UPDATE expense_transactions SET amount = $2, wallet_id = $3, date = $4, description = $5 WHERE id = $1', [costId, cost.toString(), walletId, r.date, `فوائد ورسوم قرض — ${lender}`]);
    } else {
      costId = await insertCostExpense(q, cost, { date: r.date, walletId, lender });
    }
  } else {
    drop = costId;
    costId = null;
  }
  await q.query('UPDATE debt_repayments SET wallet_id = $2, wallet_amount = NULL, wallet_date = NULL, cost_expense_id = $3 WHERE id = $1', [repaymentId, walletId, costId]);
  if (drop !== null) await tx.deleteExpense(q, drop);
}

/**
 * "Keep" — before a payment's amount or date changes, its wallet movement is
 * frozen at the amount and date it has (its expense is left as it is), so the
 * correction changes no wallet balance.
 */
export async function keepWallet(q: Queryable, repaymentId: number): Promise<void> {
  await q.query('UPDATE debt_repayments SET wallet_amount = coalesce(wallet_amount, amount), wallet_date = coalesce(wallet_date, date) WHERE id = $1 AND wallet_id IS NOT NULL', [repaymentId]);
}

/** The interest / fees expense to delete after the payment that points to it is removed. */
export async function costExpenseOf(q: Queryable, repaymentId: number): Promise<number | null> {
  return (await paymentRow(q, repaymentId)).cost_expense_id;
}

// ---------------------------------------------------------------- reading

export function installmentItems(lines: readonly LineRow[], today: IsoDate): LoanInstallmentItem[] {
  return lines.map((l) => {
    const paid = Money.of(l.principalPaid).plus(l.interestPaid).plus(l.feesPaid);
    const amount = Money.of(l.principal).plus(l.interest).plus(l.fees);
    return {
      id: l.id,
      number: l.number,
      dueDate: l.dueDate,
      principal: Money.of(l.principal).toString(),
      interest: Money.of(l.interest).toString(),
      fees: Money.of(l.fees).toString(),
      amount: amount.toString(),
      paid: paid.toString(),
      remaining: lineRemaining(l).toString(),
      principalPaid: Money.of(l.principalPaid).toString(),
      interestPaid: Money.of(l.interestPaid).toString(),
      feesPaid: Money.of(l.feesPaid).toString(),
      status: loanInstallmentStatus(l, today),
      editable: !l.allocated,
    };
  });
}

export function positionOf(lines: readonly LineRow[], terms: LoanTermsData, today: IsoDate): LoanPosition {
  const items = installmentItems(lines, today);
  const sum = (pick: (i: LoanInstallmentItem) => MoneyString) => Money.sum(items.map(pick)).toString();
  const next = items.find((i) => i.status !== 'paid');
  const overdue = items.filter((i) => i.status === 'overdue');
  return {
    frequency: terms.frequency,
    interestMethod: terms.interestMethod,
    count: items.length,
    paidCount: items.filter((i) => i.status === 'paid').length,
    totalInterest: sum((i) => i.interest),
    totalFees: sum((i) => i.fees),
    contractTotal: sum((i) => i.amount),
    paidTotal: sum((i) => i.paid),
    interestPaid: sum((i) => i.interestPaid),
    feesPaid: sum((i) => i.feesPaid),
    contractRemaining: sum((i) => i.remaining),
    nextInstallment: next ? { number: next.number, dueDate: next.dueDate, amount: next.amount, remaining: next.remaining } : null,
    overdueCount: overdue.length,
    overdueAmount: Money.sum(overdue.map((i) => i.remaining)).toString(),
  };
}

/** Loan terms of the given debts (installment loans only). */
export async function termsOf(q: Queryable, debtIds: number[]): Promise<Map<number, LoanTermsData>> {
  if (!debtIds.length) return new Map();
  const { rows } = await q.query<{ id: number; loan_terms: LoanTermsData }>("SELECT id, loan_terms FROM debts WHERE id = ANY($1::int[]) AND debt_type = 'installment'", [debtIds]);
  return new Map(rows.map((r) => [r.id, r.loan_terms]));
}

// ---------------------------------------------------------------- writing the schedule

/** Edit an installment no payment touched yet: its date, interest and fees (its principal stays). */
export async function editInstallment(q: Queryable, debtId: number, installmentId: number, debtDate: IsoDate, patch: { dueDate?: IsoDate; interest?: string; fees?: string }): Promise<void> {
  const line = (await loans.lines(q, [debtId], true)).find((l) => l.id === installmentId);
  if (!line) throw new NotFoundError('القسط غير موجود');
  if (line.allocated) {
    throw new FinancialRuleError('INVALID_STATE', 'هذا القسط دُفع منه جزء أو كله، فلا تتغير أرقامه ولا تاريخه حتى لا يتغير ما سُجل من مدفوعات.');
  }
  const dueDate = patch.dueDate ?? line.dueDate;
  if (dueDate < debtDate) throw new FinancialRuleError('INVALID_INPUT', 'تاريخ القسط لا يمكن أن يسبق تاريخ استلام القرض', { field: 'dueDate' });
  const interest = patch.interest ?? Money.of(line.interest).toString();
  const fees = patch.fees ?? Money.of(line.fees).toString();
  if (!Money.of(line.principal).plus(interest).plus(fees).isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'القسط لا يمكن أن يساوي صفراً', { field: 'interest' });
  await loans.updateLine(q, installmentId, { dueDate, interest, fees });
  await loans.syncDueDate(q, debtId);
}

/**
 * Early settlement: what clears the loan on `date`; when the contract waives
 * the interest of installments not due yet, that interest is removed from
 * them first (fees stay). Returns the amount to pay.
 */
export async function prepareSettlement(q: Queryable, debtId: number, date: IsoDate, waiveFutureInterest: boolean): Promise<string> {
  const lines = await loans.lines(q, [debtId], true);
  const quote = loanSettlementQuote(lines, date, waiveFutureInterest);
  if (!Money.of(quote.total).isPositive()) throw new FinancialRuleError('INVALID_STATE', 'تم سداد هذا القرض بالكامل بالفعل');
  if (waiveFutureInterest) {
    for (const l of lines) {
      if (l.dueDate <= date || !Money.of(l.interest).gt(l.interestPaid)) continue;
      await loans.updateLine(q, l.id, { dueDate: l.dueDate, interest: Money.of(l.interestPaid).toString(), fees: Money.of(l.fees).toString() });
    }
  }
  return quote.total;
}

export type { DebtCreate };
