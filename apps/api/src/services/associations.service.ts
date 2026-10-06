/**
 * Associations (جمعيات).
 *
 * current installment = installments paid before tracking (prior_paid_count)
 *                     + payments recorded in the app
 * Every payment recorded in the app is also an expense under the system
 * category "جمعيات" — created, edited and deleted together with it in one
 * transaction. Totals, the period schedule (monthly / biweekly / weekly),
 * end date, status, today's period and monthly obligations all come from the
 * financial engine (engine/association.ts) — never computed here.
 */
import {
  ASSOCIATIONS_CATEGORY_NAME,
  type AssociationCreate,
  type AssociationDetail,
  type AssociationListItem,
  type AssociationPaymentCreate,
  type AssociationPaymentUpdate,
  type AssociationPayoutCreate,
  type AssociationStatus,
  type AssociationTerms,
  type AssociationUpdate,
  FinancialRuleError,
  FinanceDecimal,
  Money,
  type MonthlyObligations,
  type Period,
  assertAssociationPaymentAllowed,
  assertAssociationPayoutAllowed,
  associationAction,
  associationCurrentPeriod,
  associationPayoutSummary,
  associationStatus,
  associationTimeline,
  installmentDueDate,
  installmentsBehind,
  monthlyObligations,
  resolveAssociationAmounts,
  summarizeAssociation,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/associations.repo';
import { insertExpense } from '../repositories/ledger.repo';
import { getSystemCategory } from '../repositories/reference.repo';
import { requireWallet, requireWalletForEdit } from './guards';

const NOT_FOUND = 'الجمعية غير موجودة';

/** The schedule and amounts the engine works from. */
const termsOf = (row: Pick<repo.AssociationRow, 'installmentAmount' | 'installmentsCount' | 'startDate' | 'frequency'>): AssociationTerms => ({
  installmentAmount: row.installmentAmount,
  installmentsCount: row.installmentsCount,
  startDate: row.startDate,
  frequency: row.frequency,
});

/** Shares as a plain decimal ("1.5"), and the contribution per share (older rows: installment ÷ shares). */
function amountsOf(row: repo.AssociationRow) {
  const shares = new FinanceDecimal(row.shares).toString();
  return { shares, shareAmount: row.shareAmount ?? resolveAssociationAmounts({ shares, installmentAmount: row.installmentAmount }).shareAmount };
}

function toItem(row: repo.AssociationRow, todayDate: string): AssociationListItem {
  const terms = termsOf(row);
  const current = row.priorPaidCount + row.recordedPaymentsCount;
  const s = summarizeAssociation(terms, current);
  return {
    ...row,
    ...amountsOf(row),
    status: s.status,
    currentInstallment: current,
    totalAmount: s.totalAmount,
    paidAmount: s.paidAmount,
    remainingAmount: s.remainingAmount,
    remainingInstallments: s.remainingInstallments,
    progressPercent: s.progressPercent,
    endDate: s.endDate,
    nextInstallment: s.nextInstallment,
    installmentsBehind: installmentsBehind(terms, current, todayDate),
    payoutDate: row.myTurnNumber ? installmentDueDate(terms, row.myTurnNumber) : null,
    currentPeriod: associationCurrentPeriod(terms, todayDate),
    collectionAmount: s.totalAmount,
    action: associationAction(terms, { currentInstallment: current, myTurnNumber: row.myTurnNumber, receivedAmount: row.receivedAmount, today: todayDate }),
    ...associationPayoutSummary(terms, [row.receivedAmount]),
  };
}

/** Store the status the engine derives from the paid count. */
async function refreshStatus(q: Queryable, id: number): Promise<void> {
  const row = (await repo.getAssociation(q, id))!;
  const terms = termsOf(row);
  await repo.setStatus(q, id, associationStatus(terms, row.priorPaidCount + row.recordedPaymentsCount));
}

// ---------------------------------------------------------------- read

export async function listAssociations(q: Queryable, status?: AssociationStatus): Promise<AssociationListItem[]> {
  const [rows, todayDate] = await Promise.all([repo.listAssociations(q, status), today()]);
  return rows.map((r) => toItem(r, todayDate));
}

export async function getAssociation(q: Queryable, id: number): Promise<AssociationDetail> {
  const row = await repo.getAssociation(q, id);
  if (!row) throw new NotFoundError(NOT_FOUND);
  const [payments, payouts, todayDate] = await Promise.all([repo.listPayments(q, id), repo.listPayouts(q, id), today()]);
  const terms = termsOf(row);
  const item = toItem(row, todayDate);
  return {
    ...item,
    payments: payments.map((p) => ({ ...p, dueDate: installmentDueDate(terms, p.installmentNumber) })),
    payouts,
    timeline: associationTimeline(terms, { currentInstallment: item.currentInstallment, myTurnNumber: row.myTurnNumber, today: todayDate }),
  };
}

/** Every installment falling due in the month (several for weekly / biweekly associations) — each one whole, never split. */
export async function getMonthlyObligations(q: Queryable, period: Period): Promise<MonthlyObligations> {
  const rows = await repo.listAssociations(q);
  return monthlyObligations(
    rows.map((r) => ({ id: r.id, name: r.name, ...termsOf(r), currentInstallment: r.priorPaidCount + r.recordedPaymentsCount })),
    period,
  );
}

// ---------------------------------------------------------------- write: association

export function createAssociation(db: Database, input: AssociationCreate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    if (input.defaultWalletId) await requireWallet(tx, input.defaultWalletId);
    const terms = { installmentAmount: input.installmentAmount, installmentsCount: input.installmentsCount, startDate: input.startDate, frequency: input.frequency };
    const id = await repo.insertAssociation(tx, {
      name: input.name,
      organizer_name: input.organizerName,
      frequency: input.frequency,
      installments_count: input.installmentsCount,
      shares: input.shares,
      share_amount: input.shareAmount,
      installment_amount: input.installmentAmount,
      start_date: input.startDate,
      my_turn_number: input.myTurnNumber,
      prior_paid_count: input.currentInstallment,
      default_wallet_id: input.defaultWalletId,
      notes: input.notes,
      status: associationStatus(terms, input.currentInstallment),
    });
    return getAssociation(tx, id);
  });
}

export function updateAssociation(db: Database, id: number, patch: AssociationUpdate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const existing = await repo.getAssociation(tx, id, true);
    if (!existing) throw new NotFoundError(NOT_FOUND);
    const recorded = existing.recordedPaymentsCount;

    const count = patch.installmentsCount ?? existing.installmentsCount;
    const current = patch.currentInstallment ?? existing.priorPaidCount + recorded;
    const myTurn = patch.myTurnNumber === undefined ? existing.myTurnNumber : patch.myTurnNumber;
    const startDate = patch.startDate ?? existing.startDate;

    if (current < recorded) {
      throw new FinancialRuleError(
        'INVALID_INPUT',
        `رقم القسط الحالي لا يمكن أن يقل عن عدد الأقساط المسجلة كمصروفات (${recorded})`,
        { field: 'currentInstallment' },
      );
    }
    if (current > count) {
      throw new FinancialRuleError('INVALID_INPUT', 'رقم القسط الحالي لا يتجاوز عدد الأقساط', { field: 'currentInstallment' });
    }
    if (myTurn !== null && myTurn > count) {
      throw new FinancialRuleError('INVALID_INPUT', 'دور الاستلام يجب ألا يتجاوز عدد الفترات', { field: 'myTurnNumber' });
    }
    // Shares × contribution per share = the installment (one consistent set, whichever of them changed).
    const amountsChanged = patch.shares !== undefined || patch.shareAmount !== undefined || patch.installmentAmount !== undefined;
    const before = amountsOf(existing);
    const amounts = amountsChanged
      ? resolveAssociationAmounts({
          shares: patch.shares ?? before.shares,
          shareAmount: patch.shareAmount ?? (patch.installmentAmount === undefined ? before.shareAmount : null),
          installmentAmount: patch.installmentAmount ?? (patch.shareAmount === undefined && patch.shares === undefined ? existing.installmentAmount : null),
        })
      : null;
    if (amounts && !Money.of(amounts.installmentAmount).eq(existing.installmentAmount) && recorded > 0) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        'لا يمكن تغيير قيمة القسط (عدد الأفراد أو قيمة الفرد) بعد تسجيل أقساط مدفوعة كمصروفات؛ احذف الأقساط المسجلة أولاً',
        { field: patch.shareAmount !== undefined ? 'shareAmount' : patch.shares !== undefined ? 'shares' : 'installmentAmount' },
      );
    }
    const frequency = patch.frequency ?? existing.frequency;
    if (frequency !== existing.frequency && recorded > 0) {
      throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير نظام الجمعية بعد تسجيل أقساط مدفوعة؛ مواعيدها مرتبطة به', {
        field: 'frequency',
      });
    }
    const firstPayment = await repo.earliestPaymentDate(tx, id);
    if (firstPayment && startDate > firstPayment) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ البداية لا يمكن أن يكون بعد أول قسط مسجل', { field: 'startDate' });
    }
    const firstPayout = await repo.earliestPayoutDate(tx, id);
    if (firstPayout && startDate > firstPayout) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ البداية لا يمكن أن يكون بعد أول استلام مسجل', { field: 'startDate' });
    }
    // The total can never fall below what was already collected.
    const newTerms = { installmentAmount: amounts?.installmentAmount ?? existing.installmentAmount, installmentsCount: count, startDate, frequency };
    if (associationPayoutSummary(newTerms, [existing.receivedAmount]).remainingToReceive.startsWith('-')) {
      throw new FinancialRuleError('INVALID_INPUT', 'إجمالي الجمعية لا يمكن أن يقل عن المبالغ المستلمة منها', { field: 'installmentsCount' });
    }
    if (patch.defaultWalletId && patch.defaultWalletId !== existing.defaultWalletId) await requireWallet(tx, patch.defaultWalletId);

    const prior = current - recorded;
    await repo.updateAssociation(tx, id, {
      name: patch.name,
      organizerName: patch.organizerName,
      frequency: patch.frequency,
      installmentsCount: patch.installmentsCount,
      shares: amounts?.shares,
      shareAmount: amounts?.shareAmount,
      installmentAmount: amounts?.installmentAmount,
      startDate: patch.startDate,
      myTurnNumber: patch.myTurnNumber,
      defaultWalletId: patch.defaultWalletId,
      notes: patch.notes,
      priorPaidCount: prior,
    });
    if (prior !== existing.priorPaidCount) await repo.renumberPayments(tx, id, prior);
    await refreshStatus(tx, id);
    return getAssociation(tx, id);
  });
}

/** Deletes the association, its payments and their expenses together. */
export function deleteAssociation(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getAssociation(tx, id, true))) throw new NotFoundError(NOT_FOUND);
    await repo.deleteAssociation(tx, id);
  });
}

// ---------------------------------------------------------------- write: payments

/**
 * Pay the next installment. Atomically records an expense under "جمعيات",
 * the payment linked to it, and the derived status.
 */
export function payNextInstallment(db: Database, id: number, input: AssociationPaymentCreate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    const terms = termsOf(a);
    const current = a.priorPaidCount + a.recordedPaymentsCount;
    const amount = input.amount ?? a.installmentAmount;
    assertAssociationPaymentAllowed(terms, current, amount);
    if (input.date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ دفع القسط لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    await requireWallet(tx, input.walletId, input.date);

    const category = await getSystemCategory(tx, ASSOCIATIONS_CATEGORY_NAME);
    if (!category) throw new FinancialRuleError('INVALID_STATE', 'تصنيف "جمعيات" غير موجود في النظام');

    const installmentNumber = current + 1;
    const expense = await insertExpense(tx, {
      date: input.date,
      amount,
      walletId: input.walletId,
      categoryId: category.id,
      description: `قسط جمعية "${a.name}" رقم ${installmentNumber}`,
      notes: input.notes,
    });
    await repo.insertPayment(tx, {
      associationId: id,
      installmentNumber,
      date: input.date,
      amount,
      walletId: input.walletId,
      expenseTransactionId: expense.id,
      notes: input.notes,
    });
    await refreshStatus(tx, id);
    return getAssociation(tx, id);
  });
}

export function updatePayment(db: Database, id: number, paymentId: number, patch: AssociationPaymentUpdate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    const payment = await repo.getPayment(tx, id, paymentId);
    if (!payment) throw new NotFoundError('القسط غير موجود');
    const date = patch.date ?? payment.date;
    if (date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ دفع القسط لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    const walletId = patch.walletId ?? payment.walletId;
    await requireWalletForEdit(tx, walletId, date, walletId !== payment.walletId);
    await repo.updatePaymentAndExpense(tx, payment, patch);
    return getAssociation(tx, id);
  });
}

/** Undo the most recent recorded installment (payment + its expense). */
export function deletePayment(db: Database, id: number, paymentId: number): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    const payment = await repo.getPayment(tx, id, paymentId);
    if (!payment) throw new NotFoundError('القسط غير موجود');
    if (payment.installmentNumber !== a.priorPaidCount + a.recordedPaymentsCount) {
      throw new FinancialRuleError('INVALID_STATE', 'يمكن حذف آخر قسط مسجل فقط');
    }
    await repo.deletePaymentAndExpense(tx, payment);
    await refreshStatus(tx, id);
    return getAssociation(tx, id);
  });
}

// ---------------------------------------------------------------- write: payouts (استلام الجمعية)

/**
 * Collect the pot (or part of it, e.g. a «فرد ونصف» share). The money enters
 * the wallet as an 'association_payout' movement: it returns contributions
 * that were already booked as expenses, so it is neither income nor a
 * negative expense. Total collected ≤ total contributions.
 */
export function receivePayout(db: Database, id: number, input: AssociationPayoutCreate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    const terms = termsOf(a);
    assertAssociationPayoutAllowed(terms, a.receivedAmount, input.amount);
    if (input.date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستلام لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    await requireWallet(tx, input.walletId, input.date);
    await repo.insertPayout(tx, { associationId: id, date: input.date, amount: input.amount, walletId: input.walletId, notes: input.notes });
    return getAssociation(tx, id);
  });
}

/** Undo a recorded payout (the wallet movement disappears with it). */
export function deletePayout(db: Database, id: number, payoutId: number): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    if (!(await repo.getAssociation(tx, id, true))) throw new NotFoundError(NOT_FOUND);
    if (!(await repo.getPayout(tx, id, payoutId))) throw new NotFoundError('الاستلام غير موجود');
    await repo.deletePayout(tx, payoutId);
    return getAssociation(tx, id);
  });
}
