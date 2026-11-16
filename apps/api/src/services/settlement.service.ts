/**
 * Loans (سلف — money I give) and debts (ديون — money I borrow).
 *
 * Loan given:     wallet −principal, receivable +principal (not an expense)
 * Loan returned:  receiving wallet +amount, receivable −amount (not income)
 * Debt received:  wallet +principal, liability +principal (not income)
 * Debt repaid:    wallet −amount, liability −amount (not an expense)
 *
 * A loan or debt can also be recorded without touching a wallet
 * (affectsWallet = false): the money moved before the user started tracking
 * it, so only the receivable/liability is recorded — no wallet, no opening
 * movement. Repayments still move their wallet. The choice is fixed at
 * creation, so editing never changes a record's accounting treatment.
 *
 * Status is never set by hand: a record is settled (تم ردها / اتسددت) exactly
 * when its repayments add up to its principal, so balances and status can
 * never disagree. Every multi-row change runs in one transaction and
 * re-derives the status before committing.
 *
 * A debt is simple (دين عادي — the behaviour above, the default) or an
 * installment loan (قرض بالتقسيط): a schedule with interest and fees, paid
 * installment by installment — see debt-loans.service.ts. Its principal,
 * repayments and status keep the meaning above (repayments carry the
 * principal they repay), so every total that reads debts stays right.
 */
import {
  type DebtType,
  FinancialRuleError,
  type IsoDate,
  type LoanTermsData,
  Money,
  type Period,
  type SettlementDetail,
  type SettlementListItem,
  type SettlementListQuery,
  type SettlementOverview,
  type SettlementPage,
  applyDebtRepayment,
  applyLoanRepayment,
  assertPrincipalCoversRepayments,
  isOverdue,
  outstandingOf,
  periodLabel,
  periodRange,
  addDays,
  lineRemaining,
  resolveDateFilter,
  settlementStatus,
  summarizeSettlement,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/settlements.repo';
import { type SettlementKind, type SettlementRow, SPECS } from '../repositories/settlements.repo';
import * as loanRepo from '../repositories/debt-loans.repo';
import { assertCardAcceptsSpending, assertNotOnClosedStatement } from './credit-card-guards';
import * as loans from './debt-loans.service';
import { requireWallet, requireWalletForEdit } from './guards';

export type { SettlementKind };

const LABELS: Record<SettlementKind, { notFound: string; repaymentNotFound: string; dateRule: string; repaymentDateRule: string; noWallet: string }> = {
  loan: {
    notFound: 'السلفة غير موجودة',
    repaymentNotFound: 'عملية الاسترداد غير موجودة',
    dateRule: 'تاريخ السلفة لا يمكن أن يكون بعد أول عملية استرداد',
    repaymentDateRule: 'تاريخ الاسترداد لا يمكن أن يسبق تاريخ السلفة',
    noWallet: 'هذه السلفة مسجلة بدون التأثير على المحافظ، فلا ترتبط بمحفظة',
  },
  debt: {
    notFound: 'الدين غير موجود',
    repaymentNotFound: 'عملية السداد غير موجودة',
    dateRule: 'تاريخ الدين لا يمكن أن يكون بعد أول عملية سداد',
    repaymentDateRule: 'تاريخ السداد لا يمكن أن يسبق تاريخ الدين',
    noWallet: 'هذا الدين مسجل بدون التأثير على المحافظ، فلا يرتبط بمحفظة',
  },
};

const applyRepayment = (kind: SettlementKind) => (kind === 'loan' ? applyLoanRepayment : applyDebtRepayment);

function toItem(row: SettlementRow, todayDate: string): SettlementListItem {
  return {
    ...row,
    settledPercent: summarizeSettlement(row.principal, [row.settled]).settledPercent,
    isOverdue: isOverdue(row.dueDate, row.status, todayDate),
  };
}

/** Installment loans among the rows: their schedule's position; overdue = an installment past its date unpaid. */
async function withLoans(q: Queryable, kind: SettlementKind, items: SettlementListItem[], todayDate: IsoDate): Promise<SettlementListItem[]> {
  if (kind !== 'debt') return items;
  const ids = items.filter((i) => i.debtType === 'installment').map((i) => i.id);
  if (!ids.length) return items.map((i) => ({ ...i, loan: null }));
  const [lines, terms] = await Promise.all([loanRepo.lines(q, ids), loans.termsOf(q, ids)]);
  return items.map((i) => {
    const t = terms.get(i.id);
    if (!t) return { ...i, loan: null };
    const loan = loans.positionOf(lines.filter((l) => l.debtId === i.id), t, todayDate);
    return { ...i, loan, isOverdue: i.status === 'open' && loan.overdueCount > 0 };
  });
}

const isLoan = (kind: SettlementKind, row: { debtType?: DebtType } | null) => kind === 'debt' && row?.debtType === 'installment';

/** Re-derive and store the status from principal vs. repayments. */
async function refreshStatus(q: Queryable, kind: SettlementKind, id: number, principal: string): Promise<void> {
  await repo.setStatus(q, kind, id, settlementStatus(principal, await repo.sumRepayments(q, kind, id)));
}

// ---------------------------------------------------------------- read

export async function listSettlements(q: Queryable, kind: SettlementKind, query: SettlementListQuery): Promise<SettlementPage> {
  const [page, todayDate] = await Promise.all([
    repo.listSettlements(q, kind, {
      bounds: resolveDateFilter(query),
      status: query.status,
      debtType: query.debtType,
      walletId: query.walletId,
      search: query.search,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
      page: query.page,
      pageSize: query.pageSize,
    }),
    today(),
  ]);
  return {
    items: await withLoans(q, kind, page.rows.map((r) => toItem(r, todayDate)), todayDate),
    total: page.total,
    totalPrincipal: page.totalPrincipal,
    totalRemaining: page.totalRemaining,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getSettlement(q: Queryable, kind: SettlementKind, id: number): Promise<SettlementDetail> {
  const row = await repo.getSettlement(q, kind, id);
  if (!row) throw new NotFoundError(LABELS[kind].notFound);
  const [repayments, todayDate] = await Promise.all([repo.listRepayments(q, kind, id), today()]);
  const [item] = await withLoans(q, kind, [toItem(row, todayDate)], todayDate);
  if (!isLoan(kind, row)) return { ...item!, repayments };
  const [lines, terms, numbers] = await Promise.all([loanRepo.lines(q, [id]), loans.termsOf(q, [id]), loanRepo.allocationNumbers(q, id)]);
  return {
    ...item!,
    repayments: repayments.map((r) => ({ ...r, installmentNumbers: numbers.get(r.id) ?? [] })),
    loanTerms: terms.get(id) ?? null,
    installments: loans.installmentItems(lines, todayDate),
  };
}

export async function getOverview(q: Queryable, kind: SettlementKind, period: Period): Promise<SettlementOverview> {
  const range = periodRange(period);
  const [positions, flows, todayDate] = await Promise.all([repo.allPositions(q, kind), repo.periodFlows(q, kind, range), today()]);
  const loanIds = positions.filter((p) => p.debtType === 'installment').map((p) => p.id);
  const lines = loanIds.length ? await loanRepo.lines(q, loanIds) : [];
  const items = loans.installmentItems(lines, todayDate);
  const overdueLoans = new Set(lines.filter((_, k) => items[k]!.status === 'overdue').map((l) => l.debtId));
  const overdue = (p: (typeof positions)[number]) => (p.debtType === 'installment' ? p.status === 'open' && overdueLoans.has(p.id) : isOverdue(p.dueDate, p.status, todayDate));
  const horizon = addDays(todayDate, 30);
  const upcoming = items.filter((i) => i.status !== 'paid' && i.status !== 'overdue' && i.dueDate <= horizon);
  const late = items.filter((i) => i.status === 'overdue');
  const sum = (xs: { remaining: string }[]) => Money.sum(xs.map((x) => x.remaining)).toString();
  const simpleRemaining = outstandingOf(positions.filter((p) => p.debtType !== 'installment'));
  return {
    outstanding: outstandingOf(positions),
    openCount: positions.filter((p) => p.status === 'open').length,
    overdueCount: positions.filter(overdue).length,
    settledCount: positions.filter((p) => p.status === 'settled').length,
    ...(kind === 'debt'
      ? {
          loans: {
            count: loanIds.length,
            contractRemaining: Money.of(simpleRemaining).plus(sum(items)).toString(),
            costsRemaining: Money.sum(items.map((i) => Money.of(i.interest).minus(i.interestPaid).plus(i.fees).minus(i.feesPaid))).toString(),
            upcomingCount: upcoming.length,
            upcomingAmount: sum(upcoming),
            overdueCount: late.length,
            overdueAmount: sum(late),
            periodCosts: await loanRepo.periodCosts(q, range.start, range.endExclusive),
          },
        }
      : {}),
    period: {
      label: periodLabel(period),
      principal: flows.principal,
      principalCount: flows.principal_count,
      repaid: flows.repaid,
      repaidCount: flows.repaid_count,
    },
  };
}

// ---------------------------------------------------------------- write: parent record

export interface SettlementInput {
  /** Creation only: the submission's id; a retry returns the record already saved. */
  requestId?: string;
  date: string;
  personName: string;
  /** Creation only; true when not given. */
  affectsWallet?: boolean;
  walletId: number | null;
  principal: string;
  dueDate: string | null;
  notes: string | null;
  /** Debts only: the type (creation only; simple when not given), a loan's terms, its usual repayment wallet. */
  debtType?: DebtType;
  loan?: LoanTermsData | null;
  repaymentWalletId?: number | null;
}

export function createSettlement(db: Database, kind: SettlementKind, input: SettlementInput): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    // A retry of a submission already recorded returns that record as it is.
    if (input.requestId) {
      const { rows } = await tx.query<{ id: number }>(`SELECT id FROM ${SPECS[kind].table} WHERE request_id = $1`, [input.requestId]);
      if (rows[0]) return getSettlement(tx, kind, rows[0].id);
    }
    const affectsWallet = input.affectsWallet ?? true;
    if (affectsWallet) {
      if (!input.walletId) throw new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة', { field: 'walletId' });
      await requireWallet(tx, input.walletId, input.date);
      // Money lent out of a card follows the card's pause and limit rules.
      if (kind === 'loan') await assertCardAcceptsSpending(tx, input.walletId, input.principal);
    }
    const loan = kind === 'debt' && input.debtType === 'installment' ? input.loan : null;
    if (kind === 'debt' && input.debtType === 'installment' && !loan) throw new FinancialRuleError('INVALID_INPUT', 'اكتب شروط القرض', { field: 'loan' });
    // The schedule must be reliable before anything is recorded (the engine names a missing term).
    if (loan) loans.scheduleFor(input.principal, input.date, loan);
    if (loan && input.repaymentWalletId) await requireWallet(tx, input.repaymentWalletId, input.date);
    const id = await repo.insertSettlement(tx, kind, {
      date: input.date,
      [SPECS[kind].personColumn]: input.personName,
      affects_wallet: affectsWallet,
      wallet_id: affectsWallet ? input.walletId : null,
      principal: input.principal,
      due_date: loan ? null : input.dueDate,
      notes: input.notes,
      status: 'open',
      request_id: input.requestId,
      ...(loan ? { debt_type: 'installment', loan_terms: JSON.stringify(loan), repayment_wallet_id: input.repaymentWalletId ?? null } : {}),
    });
    if (loan) await loans.writeSchedule(tx, id, input.principal, input.date, loan);
    return getSettlement(tx, kind, id);
  });
}

export function updateSettlement(
  db: Database,
  kind: SettlementKind,
  id: number,
  patch: Partial<SettlementInput>,
): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const existing = await repo.lockSettlement(tx, kind, id);
    if (!existing) throw new NotFoundError(LABELS[kind].notFound);

    const date = patch.date ?? existing.date;
    const principal = patch.principal ?? existing.principal;
    const loan = isLoan(kind, existing);
    if (!loan && (patch.loan || patch.repaymentWalletId)) throw new FinancialRuleError('INVALID_INPUT', 'هذا دين عادي بدون أقساط؛ نوع الدين لا يتغير بعد تسجيله', { field: 'loan' });
    // A loan's expected date is its last installment's.
    const dueDate = loan ? existing.dueDate : patch.dueDate === undefined ? existing.dueDate : patch.dueDate;
    // A loan given from a card: what the card was charged is fixed once a closed statement billed it.
    if (kind === 'loan' && (date !== existing.date || !Money.of(principal).eq(existing.principal) || (patch.walletId !== undefined && patch.walletId !== existing.walletId))) {
      await assertNotOnClosedStatement(tx, 'loan_given', id);
    }

    // A record kept off the wallets stays that way: it never gains a wallet (or an opening movement) by editing.
    if (!existing.affectsWallet && patch.walletId) {
      throw new FinancialRuleError('INVALID_INPUT', `${LABELS[kind].noWallet}`, { field: 'walletId' });
    }
    if (existing.affectsWallet) {
      const walletId = patch.walletId ?? existing.walletId!;
      await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
    }
    if (dueDate && dueDate < date) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستحقاق لا يمكن أن يسبق تاريخ العملية', { field: 'dueDate' });
    }
    const firstRepayment = await repo.earliestRepaymentDate(tx, kind, id);
    if (firstRepayment && date > firstRepayment) {
      throw new FinancialRuleError('INVALID_INPUT', LABELS[kind].dateRule, { field: 'date' });
    }
    const settled = await repo.sumRepayments(tx, kind, id);
    assertPrincipalCoversRepayments(principal, settled);

    // A loan's terms, principal and start date shape its schedule: they change only while nothing is paid (it is rebuilt).
    const reshaped = loan && (!!patch.loan || !Money.of(principal).eq(existing.principal) || date !== existing.date);
    const terms = loan ? (patch.loan ?? (await loans.termsOf(tx, [id])).get(id)!) : null;
    if (reshaped && firstRepayment) {
      throw new FinancialRuleError('INVALID_STATE', 'سُجلت دفعات على هذا القرض، فلا تتغير شروطه ولا أصله ولا تاريخه. عدّل الأقساط القادمة التي لم يُدفع منها شيء من جدول الأقساط.', { field: 'loan' });
    }
    if (reshaped) loans.scheduleFor(principal, date, terms!);
    if (loan && patch.repaymentWalletId) await requireWallet(tx, patch.repaymentWalletId, date);

    await repo.updateSettlement(tx, kind, id, {
      date: patch.date,
      [SPECS[kind].personColumn === 'borrower_name' ? 'borrowerName' : 'lenderName']: patch.personName,
      walletId: patch.walletId,
      principal: patch.principal,
      dueDate: loan ? undefined : patch.dueDate,
      notes: patch.notes,
      status: settlementStatus(principal, settled),
      ...(loan ? { loanTerms: patch.loan ? JSON.stringify(patch.loan) : undefined, repaymentWalletId: patch.repaymentWalletId } : {}),
    });
    if (reshaped) await loans.writeSchedule(tx, id, principal, date, terms!);
    return getSettlement(tx, kind, id);
  });
}

/** Deletes the record and its repayments together, reversing every wallet effect. */
export function deleteSettlement(db: Database, kind: SettlementKind, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.lockSettlement(tx, kind, id))) throw new NotFoundError(LABELS[kind].notFound);
    if (kind === 'loan') await assertNotOnClosedStatement(tx, 'loan_given', id);
    else {
      await assertNotOnClosedStatement(tx, 'debt_repayment', await repo.repaymentIds(tx, kind, id));
      await assertNotOnClosedStatement(tx, 'expense', await loanRepo.costExpenseIds(tx, id));
    }
    await repo.deleteSettlement(tx, kind, id);
  });
}

// ---------------------------------------------------------------- write: repayments

/** A payment as the services take it (debts: with or without a wallet, and an installment to pay). */
export interface PaymentInput {
  date: string;
  amount: string;
  walletId: number | null;
  notes?: string | null;
  requestId?: string;
  /** Debts only (default true): false records a payment whose money moved outside the app — no wallet transaction. */
  affectsWallet?: boolean;
  /** Installment loans: the installment it pays, and optionally its principal / interest / fees split. */
  installmentId?: number;
  split?: { principal: string; interest: string; fees: string };
}

const chooseWallet = () => new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة', { field: 'walletId' });

/**
 * Record one actual payment. A debt payment retried with the same requestId
 * returns the one already recorded (no second wallet movement). A debt payment
 * may have no wallet impact (affectsWallet false): it pays the debt, and no
 * wallet transaction is created — now or later. For an installment loan the
 * amount is everything paid: it covers the chosen installment (or the oldest
 * ones) — fees, interest, principal — and only its principal reduces the debt.
 */
export function addRepayment(db: Database, kind: SettlementKind, id: number, input: PaymentInput): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    if (kind === 'debt' && input.requestId) {
      const done = await loanRepo.repaymentByRequestId(tx, input.requestId);
      if (done) {
        if (done.debtId !== id) throw new FinancialRuleError('DUPLICATE', 'هذا الطلب سُجل بالفعل على دين آخر');
        return getSettlement(tx, kind, id);
      }
    }
    const parent = await repo.lockSettlement(tx, kind, id);
    if (!parent) throw new NotFoundError(LABELS[kind].notFound);
    if (input.date < parent.date) {
      throw new FinancialRuleError('INVALID_INPUT', LABELS[kind].repaymentDateRule, { field: 'date' });
    }
    const affects = kind === 'loan' || (input.affectsWallet ?? true);
    const walletId = affects ? input.walletId : null;
    if (affects) {
      if (!walletId) throw chooseWallet();
      await requireWallet(tx, walletId, input.date);
      // A debt repaid out of a card follows the card's pause and limit rules (a loan repaid to us is money in).
      if (kind === 'debt') await assertCardAcceptsSpending(tx, walletId, input.amount);
    }
    const values = { date: input.date, amount: input.amount, walletId, notes: input.notes ?? null, requestId: kind === 'debt' ? input.requestId : undefined };
    if (isLoan(kind, parent)) {
      const repaymentId = await repo.insertRepayment(tx, kind, id, values);
      await loans.allocatePayment(tx, id, repaymentId, input);
      await loans.applyWallet(tx, repaymentId, walletId, parent.personName);
    } else {
      if (input.installmentId || input.split) throw new FinancialRuleError('INVALID_INPUT', 'هذا دين عادي بدون جدول أقساط', { field: 'installmentId' });
      applyRepayment(kind)(parent.principal, await repo.sumRepayments(tx, kind, id), input.amount);
      await repo.insertRepayment(tx, kind, id, values);
    }
    await refreshStatus(tx, kind, id, parent.principal);
    return getSettlement(tx, kind, id);
  });
}

/**
 * Installments paid before the loan was entered in the app: every installment
 * up to `throughNumber` that is not fully paid is recorded paid (what is left
 * of it), on its due date, WITHOUT wallet impact — the money left a wallet
 * long ago, so nothing is deducted now.
 */
export function recordPriorInstallments(db: Database, id: number, input: { throughNumber: number; requestId?: string }): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    if (input.requestId && (await loanRepo.repaymentByRequestId(tx, input.requestId))) return getSettlement(tx, 'debt', id);
    const parent = await repo.lockSettlement(tx, 'debt', id);
    if (!parent) throw new NotFoundError(LABELS.debt.notFound);
    if (!isLoan('debt', parent)) throw new FinancialRuleError('INVALID_STATE', 'هذا دين عادي بدون جدول أقساط');
    let requestId = input.requestId;
    let recorded = 0;
    for (const line of await loanRepo.lines(tx, [id], true)) {
      if (line.number > input.throughNumber) break;
      const left = lineRemaining(line);
      if (!left.isPositive()) continue;
      const date = line.dueDate < parent.date ? parent.date : line.dueDate;
      const repaymentId = await repo.insertRepayment(tx, 'debt', id, { date, amount: left.toString(), walletId: null, notes: 'مدفوع قبل تسجيل القرض', requestId });
      requestId = undefined;
      await loans.allocatePayment(tx, id, repaymentId, { amount: left.toString(), installmentId: line.id });
      recorded++;
    }
    if (!recorded) throw new FinancialRuleError('INVALID_STATE', 'هذه الأقساط مدفوعة بالكامل بالفعل');
    await refreshStatus(tx, 'debt', id, parent.principal);
    return getSettlement(tx, 'debt', id);
  });
}

/** Early settlement of an installment loan: pays what clears it (optionally without the future installments' interest). */
export function settleLoan(
  db: Database,
  id: number,
  input: { date: string; walletId: number; waiveFutureInterest: boolean; notes: string | null; requestId?: string },
): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    if (input.requestId && (await loanRepo.repaymentByRequestId(tx, input.requestId))) return getSettlement(tx, 'debt', id);
    const parent = await repo.lockSettlement(tx, 'debt', id);
    if (!parent) throw new NotFoundError(LABELS.debt.notFound);
    if (!isLoan('debt', parent)) throw new FinancialRuleError('INVALID_STATE', 'السداد المبكر للقروض بالتقسيط؛ سجّل سداد الدين العادي بالمبلغ المتبقي');
    if (input.date < parent.date) throw new FinancialRuleError('INVALID_INPUT', LABELS.debt.repaymentDateRule, { field: 'date' });
    await requireWallet(tx, input.walletId, input.date);
    const amount = await loans.prepareSettlement(tx, id, input.date, input.waiveFutureInterest);
    await assertCardAcceptsSpending(tx, input.walletId, amount);
    const repaymentId = await repo.insertRepayment(tx, 'debt', id, { date: input.date, amount, walletId: input.walletId, notes: input.notes ?? 'سداد مبكر', requestId: input.requestId });
    await loans.allocatePayment(tx, id, repaymentId, { amount });
    await loans.applyWallet(tx, repaymentId, input.walletId, parent.personName);
    await refreshStatus(tx, 'debt', id, parent.principal);
    return getSettlement(tx, 'debt', id);
  });
}

/** Edit an installment no payment touched (its date, interest, fees). */
export function editLoanInstallment(db: Database, id: number, installmentId: number, patch: { dueDate?: string; interest?: string; fees?: string }): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const parent = await repo.lockSettlement(tx, 'debt', id);
    if (!parent) throw new NotFoundError(LABELS.debt.notFound);
    if (!isLoan('debt', parent)) throw new FinancialRuleError('INVALID_STATE', 'هذا دين عادي بدون جدول أقساط');
    await loans.editInstallment(tx, id, installmentId, parent.date, patch);
    return getSettlement(tx, 'debt', id);
  });
}

/** A correction of a payment (debts: the wallet choice, and the installment / split too). */
export interface PaymentPatch {
  date?: string;
  amount?: string;
  walletId?: number | null;
  notes?: string | null;
  walletImpact?: 'apply' | 'keep';
  affectsWallet?: boolean;
  installmentId?: number;
  split?: { principal: string; interest: string; fees: string };
}

/**
 * Correct a payment. Debts choose what happens to the wallet:
 * - 'apply' (default): the wallet follows the corrected payment — its one
 *   transaction is adjusted in place, created once (affectsWallet true on a
 *   payment that had none) or removed (affectsWallet false); never doubled.
 * - 'keep': only the payment and its installments change; its wallet
 *   transaction, if any, keeps its amount, date and wallet.
 * A loan payment is re-allocated on its own (to the same installment when it
 * paid exactly one, or the one chosen); other payments are never recomputed.
 * A notes-only correction never touches the wallet.
 */
export function updateRepayment(db: Database, kind: SettlementKind, id: number, repaymentId: number, patch: PaymentPatch): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const parent = await repo.lockSettlement(tx, kind, id);
    if (!parent) throw new NotFoundError(LABELS[kind].notFound);
    const existing = await repo.getRepayment(tx, kind, id, repaymentId);
    if (!existing) throw new NotFoundError(LABELS[kind].repaymentNotFound);
    const date = patch.date ?? existing.date;
    if (date < parent.date) throw new FinancialRuleError('INVALID_INPUT', LABELS[kind].repaymentDateRule, { field: 'date' });

    if (kind === 'loan') {
      const walletId = patch.walletId ?? existing.walletId!;
      await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
      if (patch.amount !== undefined) applyRepayment(kind)(parent.principal, await repo.sumRepayments(tx, kind, id, repaymentId), patch.amount);
      await repo.updateRepayment(tx, kind, repaymentId, { date: patch.date, amount: patch.amount, walletId: patch.walletId ?? undefined, notes: patch.notes });
      await refreshStatus(tx, kind, id, parent.principal);
      return getSettlement(tx, kind, id);
    }

    const keep = patch.walletImpact === 'keep';
    const loan = isLoan(kind, parent);
    if (!loan && (patch.installmentId || patch.split)) throw new FinancialRuleError('INVALID_INPUT', 'هذا دين عادي بدون جدول أقساط', { field: 'installmentId' });
    const total = loan ? await loans.paymentTotal(tx, repaymentId, existing.amount) : Money.of(existing.amount);
    const amountChanged = patch.amount !== undefined && !Money.of(patch.amount).eq(total);
    const reallocate = loan && (amountChanged || patch.installmentId !== undefined || patch.split !== undefined);
    const walletRelevant = amountChanged || reallocate || date !== existing.date || patch.walletId !== undefined || patch.affectsWallet !== undefined;
    const affects = keep ? existing.walletId !== null : (patch.affectsWallet ?? existing.walletId !== null);
    const walletId = keep ? existing.walletId : affects ? (patch.walletId ?? existing.walletId) : null;

    if (!keep && walletRelevant) {
      if (affects && !walletId) throw chooseWallet();
      // The wallet transaction changes: not when a closed card statement billed it.
      await assertNotOnClosedStatement(tx, 'debt_repayment', repaymentId);
      const cost = await loans.costExpenseOf(tx, repaymentId);
      if (cost !== null) await assertNotOnClosedStatement(tx, 'expense', cost);
      if (walletId) await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
    }
    // "Keep": the wallet movement is frozen at what it is before the payment changes.
    if (keep) await loans.keepWallet(tx, repaymentId);
    await repo.updateRepayment(tx, kind, repaymentId, { date: patch.date, notes: patch.notes });

    if (reallocate) {
      const installmentId = patch.installmentId ?? (await loans.singleInstallmentOf(tx, repaymentId));
      await loans.releaseAllocations(tx, repaymentId);
      await loans.allocatePayment(tx, id, repaymentId, { amount: patch.amount ?? total.toString(), installmentId, split: patch.split });
    } else if (!loan && amountChanged) {
      applyRepayment(kind)(parent.principal, await repo.sumRepayments(tx, kind, id, repaymentId), patch.amount!);
      await repo.updateRepayment(tx, kind, repaymentId, { amount: patch.amount });
    }
    if (!keep && walletRelevant) await loans.applyWallet(tx, repaymentId, walletId, parent.personName);
    await refreshStatus(tx, kind, id, parent.principal);
    return getSettlement(tx, kind, id);
  });
}

/** Remove a payment (the reversal): its wallet transaction and interest / fees expense go with it; other payments stay as they are. */
export function deleteRepayment(db: Database, kind: SettlementKind, id: number, repaymentId: number): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const parent = await repo.lockSettlement(tx, kind, id);
    if (!parent) throw new NotFoundError(LABELS[kind].notFound);
    if (!(await repo.getRepayment(tx, kind, id, repaymentId))) throw new NotFoundError(LABELS[kind].repaymentNotFound);
    let cost: number | null = null;
    if (kind === 'debt') {
      await assertNotOnClosedStatement(tx, 'debt_repayment', repaymentId);
      cost = await loans.costExpenseOf(tx, repaymentId);
      if (cost !== null) await assertNotOnClosedStatement(tx, 'expense', cost);
      await loans.releaseAllocations(tx, repaymentId);
    }
    await repo.deleteRepayment(tx, kind, repaymentId);
    if (cost !== null) await tx.query('DELETE FROM expense_transactions WHERE id = $1', [cost]);
    await refreshStatus(tx, kind, id, parent.principal);
    return getSettlement(tx, kind, id);
  });
}
