/**
 * Associations (جمعيات).
 *
 * current installment = installments paid before tracking (prior_paid_count)
 *                     + installments whose recorded payments reach the installment amount
 * An installment may be paid at once or in several partial payments; every
 * payment recorded in the app is also an expense of the amount actually paid
 * under the system category "جمعيات" — created, edited and deleted together
 * with it in one transaction, after checking the wallet holds it (the
 * association and the wallet rows are locked, so concurrent payments can
 * neither overpay an installment nor spend the same balance twice). A
 * payment may be reversed: it stays in the history, marked, and its expense
 * leaves the ledger (the wallet gets the amount back). Fees: a payment from a
 * wallet with a fee rule (InstaPay, a wallet's transfer fee…) carries that
 * fee unless the user turns it off for the payment (applyFee, default on) —
 * worked out here with the wallet's rule (engine/transfer-fee.ts, as for an
 * expense), never taken from the client, recorded on the payment's expense
 * and booked as its own «رسوم التحويل» expense (one per payment, removed with
 * it). The installment counts the amount only; the wallet pays amount + fee. Totals, the period schedule (monthly / biweekly / weekly),
 * end date, status, today's period and monthly obligations all come from the
 * financial engine (engine/association.ts) — never computed here.
 */
import {
  ASSOCIATIONS_CATEGORY_NAME,
  ASSOCIATION_PAYOUTS_SOURCE_NAME,
  type AssociationCreate,
  type AssociationDetail,
  type AssociationInstallmentItem,
  type AssociationListItem,
  type AssociationPaymentCreate,
  type AssociationPaymentItem,
  type AssociationPaymentReverse,
  type AssociationPaymentUpdate,
  type AssociationPayoutCreate,
  type AssociationStatus,
  type AssociationTerms,
  type AssociationTurnCollect,
  type AssociationUpdate,
  type CollectionTurn,
  FinancialRuleError,
  type IsoDate,
  FinanceDecimal,
  Money,
  type MonthlyObligations,
  type Period,
  assertAssociationPaymentAllowed,
  assertAssociationPayoutAllowed,
  assertTurnCollectable,
  associationAction,
  associationScheduleProblem,
  associationCollectionTurns,
  associationCurrentPeriod,
  associationPoolPerPeriod,
  associationPayoutSummary,
  associationStatus,
  associationTimeline,
  collectionTurnWeights,
  halfTurnsProblem,
  storedHalfTurns,
  collectionTurnsProblem,
  installmentDueDate,
  installmentPaymentState,
  installmentsBehind,
  monthDaysProblem,
  monthlyObligations,
  resolveAssociationAmounts,
  summarizeAssociation,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { HttpError, NotFoundError } from '../lib/errors';
import * as repo from '../repositories/associations.repo';
import { insertExpense, insertIncome } from '../repositories/ledger.repo';
import { findNameConflict, getSystemCategory } from '../repositories/reference.repo';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { readMemo } from '../lib/read-memo';
import { type ExpenseFee, expenseFeeFor, syncFee } from './expense.service';
import { requireWallet, requireWalletForEdit } from './guards';
import { assertWalletCovers } from './wallet.service';
import { checkEditedInstrument, instrumentOrNull, requireInstrumentFor } from './instruments.service';

const NOT_FOUND = 'الجمعية غير موجودة';
const PAYMENT_NOT_FOUND = 'الدفعة غير موجودة';
const REVERSED = 'تم التراجع عن هذه الدفعة';
const REVERSE_LATEST_FIRST = 'يمكن التراجع عن دفعات آخر قسط مسجل فقط؛ تراجع عن دفعات الأقساط الأحدث أولاً';

/** The schedule and amounts the engine works from. */
const termsOf = (
  row: Pick<repo.AssociationRow, 'installmentAmount' | 'installmentsCount' | 'startDate' | 'frequency' | 'monthDay1' | 'monthDay2'>,
): AssociationTerms => ({
  installmentAmount: row.installmentAmount,
  installmentsCount: row.installmentsCount,
  startDate: row.startDate,
  frequency: row.frequency,
  monthDay1: row.monthDay1,
  monthDay2: row.monthDay2,
});

/** Shares as a plain decimal ("1.5"), and the contribution per share (older rows: installment ÷ shares). */
function amountsOf(row: repo.AssociationRow) {
  const shares = new FinanceDecimal(row.shares).toString();
  return { shares, shareAmount: row.shareAmount ?? resolveAssociationAmounts({ shares, installmentAmount: row.installmentAmount }).shareAmount };
}

/** The member's turns with amounts and states (engine), from the stored turns and payouts. */
function turnsOf(row: repo.AssociationRow, turnRows: repo.TurnRow[], todayDate: string): CollectionTurn[] {
  const { shareAmount } = amountsOf(row);
  return associationCollectionTurns(
    { ...termsOf(row), shareAmount },
    turnRows.map((t) => ({ id: t.id, turnNumber: t.turnNumber, periodNumber: t.periodNumber, weight: t.weight, linkedReceived: t.linkedReceived })),
    { receivedAmount: row.receivedAmount, today: todayDate },
  );
}

/** Installments fully paid (a partly paid one doesn't count) and what was paid towards the next one. */
const paidOf = (row: repo.AssociationRow) => ({ current: row.priorPaidCount + row.paidInstallmentsCount, openPaid: row.openInstallmentPaid });

function toItem(row: repo.AssociationRow, todayDate: string, turnRows: repo.TurnRow[]): AssociationListItem {
  const terms = termsOf(row);
  const { current, openPaid } = paidOf(row);
  const s = summarizeAssociation(terms, current, openPaid);
  const amounts = amountsOf(row);
  const turns = turnsOf(row, turnRows, todayDate);
  const pool = associationPoolPerPeriod(amounts.shareAmount, row.installmentsCount);
  return {
    ...row,
    ...amounts,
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
    // The next turn still to collect (or the first turn once all are collected).
    payoutDate: (turns.find((t) => t.status !== 'collected') ?? turns[0])?.date ?? null,
    currentPeriod: associationCurrentPeriod(terms, todayDate),
    collectionAmount: s.totalAmount,
    totalShares: row.installmentsCount,
    poolPerPeriod: pool,
    turnAmount: pool,
    halfTurns: row.halfTurns ?? null,
    turnsRequired: collectionTurnWeights(amounts.shares, row.halfTurns).length,
    turns,
    openInstallmentPaid: Money.of(openPaid).toString(),
    action: associationAction(terms, { currentInstallment: current, turns, openPaid }),
    ...associationPayoutSummary(terms, [row.receivedAmount]),
  };
}

/** Store the status the engine derives from the paid count. */
async function refreshStatus(q: Queryable, id: number): Promise<void> {
  const row = (await repo.getAssociation(q, id))!;
  const terms = termsOf(row);
  await repo.setStatus(q, id, associationStatus(terms, paidOf(row).current));
}

// ---------------------------------------------------------------- read

export async function listAssociations(q: Queryable, status?: AssociationStatus): Promise<AssociationListItem[]> {
  return readMemo(`associations:${status ?? ''}`, () => readAssociations(q, status));
}

async function readAssociations(q: Queryable, status?: AssociationStatus): Promise<AssociationListItem[]> {
  const [rows, todayDate] = await Promise.all([repo.listAssociations(q, status), today()]);
  const turns = await repo.listTurns(
    q,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toItem(r, todayDate, turns.filter((t) => t.associationId === r.id)));
}

export async function getAssociation(q: Queryable, id: number): Promise<AssociationDetail> {
  return readMemo(`association:${id}`, () => readAssociation(q, id));
}

async function readAssociation(q: Queryable, id: number): Promise<AssociationDetail> {
  const row = await repo.getAssociation(q, id);
  if (!row) throw new NotFoundError(NOT_FOUND);
  const [payments, payouts, turnRows, todayDate] = await Promise.all([repo.listPayments(q, id), repo.listPayouts(q, id), repo.listTurns(q, [id]), today()]);
  const terms = termsOf(row);
  const item = toItem(row, todayDate, turnRows);
  // Only the payments of the latest installment with active payments can be reversed (installments are paid in order).
  const latest = Math.max(0, ...payments.filter((p) => !p.reversedAt).map((p) => p.installmentNumber));
  const items = payments.map(
    (p): AssociationPaymentItem => ({
      ...p,
      dueDate: installmentDueDate(terms, p.installmentNumber),
      kind: Money.of(p.amount).lt(row.installmentAmount) ? 'partial' : 'full',
      canReverse: !p.reversedAt && p.installmentNumber === latest,
      reverseBlockedReason: p.reversedAt ? REVERSED : p.installmentNumber === latest ? null : REVERSE_LATEST_FIRST,
    }),
  );
  // The payments grouped by installment: one for a whole payment, several for partial ones. Reversed
  // payments stay listed in their installment for the history; its amounts and status count active ones only.
  const installments: AssociationInstallmentItem[] = [];
  for (const p of items) {
    let group = installments[installments.length - 1];
    if (group?.installmentNumber !== p.installmentNumber) {
      group = { installmentNumber: p.installmentNumber, dueDate: p.dueDate, ...installmentPaymentState(row.installmentAmount, '0'), payments: [] };
      installments.push(group);
    }
    group.payments.push(p);
    Object.assign(group, installmentPaymentState(row.installmentAmount, Money.sum(group.payments.filter((x) => !x.reversedAt).map((x) => x.amount))));
  }
  return {
    ...item,
    payments: items,
    installments,
    payouts,
    timeline: associationTimeline(terms, { currentInstallment: item.currentInstallment, turns: item.turns, today: todayDate, openPaid: item.openInstallmentPaid }),
  };
}

/** Every installment falling due in the month (several for weekly / biweekly associations) — each one whole, never split. */
export async function getMonthlyObligations(q: Queryable, period: Period): Promise<MonthlyObligations> {
  const rows = await readMemo('associationRows', () => repo.listAssociations(q));
  return monthlyObligations(
    rows.map((r) => ({ id: r.id, name: r.name, ...termsOf(r), currentInstallment: paidOf(r).current, openPaid: r.openInstallmentPaid })),
    period,
  );
}

// ---------------------------------------------------------------- write: association

export function createAssociation(db: Database, input: AssociationCreate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    if (input.defaultWalletId) await requireWallet(tx, input.defaultWalletId);
    const terms = {
      installmentAmount: input.installmentAmount,
      installmentsCount: input.installmentsCount,
      startDate: input.startDate,
      frequency: input.frequency,
      monthDay1: input.monthDay1,
      monthDay2: input.monthDay2,
    };
    const scheduleProblem = associationScheduleProblem(terms);
    if (scheduleProblem) throw new FinancialRuleError('INVALID_INPUT', scheduleProblem, { field: 'startDate' });
    const id = await repo.insertAssociation(tx, {
      name: input.name,
      organizer_name: input.organizerName,
      frequency: input.frequency,
      month_day_1: input.monthDay1,
      month_day_2: input.monthDay2,
      installments_count: input.installmentsCount,
      shares: input.shares,
      half_turns: input.halfTurns ?? undefined,
      share_amount: input.shareAmount,
      installment_amount: input.installmentAmount,
      start_date: input.startDate,
      my_turn_number: input.collectionTurns[0] ?? null,
      prior_paid_count: input.currentInstallment,
      default_wallet_id: input.defaultWalletId,
      notes: input.notes,
      status: associationStatus(terms, input.currentInstallment),
    });
    await repo.replaceTurns(tx, id, input.collectionTurns, collectionTurnWeights(input.shares, input.halfTurns));
    return getAssociation(tx, id);
  });
}

export function updateAssociation(db: Database, id: number, patch: AssociationUpdate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const existing = await repo.getAssociation(tx, id, true);
    if (!existing) throw new NotFoundError(NOT_FOUND);
    // Fully paid recorded installments; a partly paid one follows them (so it needs a period of its own).
    const recorded = existing.paidInstallmentsCount;
    const open = existing.recordedInstallmentsCount - existing.paidInstallmentsCount;

    const count = patch.installmentsCount ?? existing.installmentsCount;
    const current = patch.currentInstallment ?? existing.priorPaidCount + recorded;
    const startDate = patch.startDate ?? existing.startDate;

    if (current < recorded) {
      throw new FinancialRuleError(
        'INVALID_INPUT',
        `رقم القسط الحالي لا يمكن أن يقل عن عدد الأقساط المسجلة كمصروفات (${recorded})`,
        { field: 'currentInstallment' },
      );
    }
    if (current + open > count) {
      throw new FinancialRuleError(
        'INVALID_INPUT',
        open ? 'رقم القسط الحالي يجب أن يترك قسطاً للدفعة الجزئية المسجلة — لا يتجاوز عدد الأقساط' : 'رقم القسط الحالي لا يتجاوز عدد الأقساط',
        { field: 'currentInstallment' },
      );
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
    if (amounts && !Money.of(amounts.installmentAmount).eq(existing.installmentAmount) && existing.recordedPaymentsCount > 0) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        'لا يمكن تغيير قيمة القسط (عدد الأفراد أو قيمة الفرد) بعد تسجيل أقساط مدفوعة كمصروفات؛ احذف الأقساط المسجلة أولاً',
        { field: patch.shareAmount !== undefined ? 'shareAmount' : patch.shares !== undefined ? 'shares' : 'installmentAmount' },
      );
    }
    const frequency = patch.frequency ?? existing.frequency;
    // Twice a month keeps its days unless new ones are given; any other frequency has none.
    const twiceAMonth = frequency === 'semimonthly';
    const monthDay1 = twiceAMonth ? (patch.monthDay1 !== undefined ? patch.monthDay1 : existing.monthDay1) : null;
    const monthDay2 = twiceAMonth ? (patch.monthDay2 !== undefined ? patch.monthDay2 : existing.monthDay2) : null;
    const scheduleChanged = frequency !== existing.frequency || monthDay1 !== existing.monthDay1 || monthDay2 !== existing.monthDay2;
    // Recorded installments and collections are tied to the dates the schedule gave them:
    // changing the schedule afterwards would move them silently, so it is refused.
    if (scheduleChanged && existing.recordedPaymentsCount > 0) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        frequency !== existing.frequency
          ? 'لا يمكن تغيير نظام الجمعية بعد تسجيل أقساط مدفوعة؛ مواعيدها مرتبطة به'
          : 'لا يمكن تغيير يومي الدفع بعد تسجيل أقساط مدفوعة؛ مواعيدها مرتبطة بهما',
        { field: frequency !== existing.frequency ? 'frequency' : 'monthDay1' },
      );
    }
    if (scheduleChanged && Money.of(existing.receivedAmount).isPositive()) {
      throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير نظام الجمعية أو يومي الدفع بعد تسجيل استلام منها؛ مواعيد الأدوار مرتبطة بهما', {
        field: frequency !== existing.frequency ? 'frequency' : 'monthDay1',
      });
    }
    const scheduleProblem = associationScheduleProblem({ startDate, frequency, monthDay1, monthDay2 });
    if (scheduleProblem) {
      throw new FinancialRuleError('INVALID_INPUT', scheduleProblem, {
        field: monthDaysProblem(monthDay1, monthDay2) ? 'monthDay1' : 'startDate',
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
    const newTerms = { installmentAmount: amounts?.installmentAmount ?? existing.installmentAmount, installmentsCount: count, startDate, frequency, monthDay1, monthDay2 };
    if (associationPayoutSummary(newTerms, [existing.receivedAmount]).remainingToReceive.startsWith('-')) {
      throw new FinancialRuleError('INVALID_INPUT', 'إجمالي الجمعية لا يمكن أن يقل عن المبالغ المستلمة منها', { field: 'installmentsCount' });
    }
    if (patch.defaultWalletId && patch.defaultWalletId !== existing.defaultWalletId) await requireWallet(tx, patch.defaultWalletId);

    // Collection turns: one per share, unique periods within the association. Given explicitly,
    // or the single legacy myTurnNumber, or else the stored turns (which must still fit).
    const shares = amounts?.shares ?? amountsOf(existing).shares;
    const storedTurns = await repo.listTurns(tx, [id]);
    const storedPeriods = storedTurns.map((t) => t.periodNumber);
    const periods =
      patch.collectionTurns ?? (patch.myTurnNumber === undefined ? storedPeriods : patch.myTurnNumber === null ? [] : [patch.myTurnNumber]);
    // The split into whole and half turns: as given, else the stored one while it still fits the shares, else the default.
    if (patch.halfTurns !== null && patch.halfTurns !== undefined) {
      const split = halfTurnsProblem(shares, patch.halfTurns);
      if (split) throw new FinancialRuleError('INVALID_INPUT', split, { field: 'halfTurns' });
    }
    const keptHalfTurns = existing.halfTurns !== null && existing.halfTurns !== undefined && !halfTurnsProblem(shares, existing.halfTurns) ? existing.halfTurns : null;
    const halfTurns = storedHalfTurns(shares, patch.halfTurns !== undefined ? patch.halfTurns : keptHalfTurns);
    const weights = collectionTurnWeights(shares, halfTurns);
    // Checked whenever turns, shares, their split or the number of periods change (a name edit never trips over older data).
    const turnsTouched =
      patch.collectionTurns !== undefined || patch.myTurnNumber !== undefined || patch.halfTurns !== undefined || amounts !== null || patch.installmentsCount !== undefined;
    const problem = turnsTouched ? collectionTurnsProblem(shares, count, periods, halfTurns) : null;
    if (problem) {
      const field = patch.collectionTurns !== undefined ? 'collectionTurns' : patch.myTurnNumber !== undefined ? 'myTurnNumber' : patch.halfTurns !== undefined ? 'halfTurns' : 'shares';
      const withTurns = patch.collectionTurns === undefined && (patch.shares !== undefined || patch.halfTurns !== undefined);
      throw new FinancialRuleError('INVALID_INPUT', withTurns ? `${problem} — عدّل أدوار الاستلام مع عدد الحصص` : problem, { field });
    }
    const turnsChanged =
      periods.length !== storedTurns.length || periods.some((p, i) => p !== storedTurns[i]!.periodNumber || weights[i] !== storedTurns[i]!.weight);
    if (turnsChanged && Money.of(existing.receivedAmount).isPositive()) {
      throw new FinancialRuleError('INVALID_STATE', 'لا يمكن تغيير أدوار الاستلام أو عدد الحصص بعد تسجيل استلام من الجمعية؛ احذف الاستلام أولاً', {
        field: patch.collectionTurns !== undefined ? 'collectionTurns' : patch.halfTurns !== undefined ? 'halfTurns' : 'shares',
      });
    }

    const prior = current - recorded;
    await repo.updateAssociation(tx, id, {
      name: patch.name,
      organizerName: patch.organizerName,
      frequency: patch.frequency,
      // Snake case: the row builder doesn't split a trailing digit (monthDay1 → month_day_1).
      month_day_1: scheduleChanged ? monthDay1 : undefined,
      month_day_2: scheduleChanged ? monthDay2 : undefined,
      installmentsCount: patch.installmentsCount,
      shares: amounts?.shares,
      halfTurns: halfTurns !== (existing.halfTurns ?? null) ? halfTurns : undefined,
      shareAmount: amounts?.shareAmount,
      installmentAmount: amounts?.installmentAmount,
      startDate: patch.startDate,
      myTurnNumber: turnsChanged ? (periods[0] ?? null) : undefined,
      defaultWalletId: patch.defaultWalletId,
      notes: patch.notes,
      priorPaidCount: prior,
    });
    if (prior !== existing.priorPaidCount) await repo.renumberPayments(tx, id, prior);
    if (turnsChanged) await repo.replaceTurns(tx, id, periods, weights);
    await refreshStatus(tx, id);
    return getAssociation(tx, id);
  });
}

/** Deletes the association, its payments and their expenses together. */
export function deleteAssociation(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getAssociation(tx, id, true))) throw new NotFoundError(NOT_FOUND);
    await assertNotOnClosedStatement(tx, 'expense', await repo.paymentExpenseIds(tx, id));
    await repo.deleteAssociation(tx, id);
  });
}

// ---------------------------------------------------------------- write: payments

/**
 * Pay the next installment — all of what is left of it (the default) or part
 * of it. Atomically records an expense of the amount paid under "جمعيات", the
 * payment linked to it, and the derived status. The association row is
 * locked first, so two payments can't both take the same remainder.
 */
export function payNextInstallment(db: Database, id: number, input: AssociationPaymentCreate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    // A retry of a payment already recorded returns the association as it is (no second payment).
    if (input.requestId) {
      const { rows } = await tx.query('SELECT 1 FROM association_payments WHERE association_id = $1 AND request_id = $2', [id, input.requestId]);
      if (rows[0]) return getAssociation(tx, id);
    }
    const terms = termsOf(a);
    const { current, openPaid } = paidOf(a);
    const amount = Money.of(input.amount ?? Money.of(a.installmentAmount).minus(openPaid)).toString();
    assertAssociationPaymentAllowed(terms, current, amount, openPaid);
    if (input.date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ دفع القسط لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    const wallet = await requireWallet(tx, input.walletId, input.date);
    // How it was paid (InstaPay, a card… of this wallet): its own fee rule applies in place of the wallet's.
    const instrument = input.instrumentId ? await requireInstrumentFor(tx, input.instrumentId, wallet) : null;
    // The fee on this payment, from that rule — the client only says whether to apply it.
    const applyFee = input.applyFee ?? true;
    const fee = expenseFeeFor(wallet, amount, applyFee, instrument);
    await assertWalletCovers(tx, wallet, Money.of(amount).plus(fee.amount).toString(), `قسط الجمعية «${a.name}»`);

    const category = await getSystemCategory(tx, ASSOCIATIONS_CATEGORY_NAME);
    if (!category) throw new FinancialRuleError('INVALID_STATE', 'تصنيف "جمعيات" غير موجود في النظام');

    const installmentNumber = current + 1;
    const partial = Money.of(amount).lt(a.installmentAmount);
    const description = partial ? `دفعة من قسط جمعية "${a.name}" رقم ${installmentNumber}` : `قسط جمعية "${a.name}" رقم ${installmentNumber}`;
    const expense = await insertExpense(tx, {
      date: input.date,
      amount,
      walletId: input.walletId,
      categoryId: category.id,
      description,
      notes: input.notes,
      instrumentId: instrument?.id ?? null,
    });
    await recordFee(tx, expense.id, { walletId: input.walletId, date: input.date, label: description }, applyFee, fee);
    await repo.insertPayment(tx, {
      associationId: id,
      installmentNumber,
      date: input.date,
      amount,
      walletId: input.walletId,
      expenseTransactionId: expense.id,
      notes: input.notes,
      requestId: input.requestId ?? null,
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
    if (payment.reversedAt || payment.expenseTransactionId === null) throw new FinancialRuleError('INVALID_STATE', `${REVERSED}؛ لا يمكن تعديلها`);
    const date = patch.date ?? payment.date;
    if (date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ دفع القسط لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    const walletId = patch.walletId ?? payment.walletId;
    const recorded = await repo.getPaymentFee(tx, payment.expenseTransactionId);
    const applyFee = patch.applyFee ?? recorded.applyFee;
    const moved = walletId !== payment.walletId;
    const wallet = await requireWalletForEdit(tx, walletId, date, moved);
    const instrumentId = await checkEditedInstrument(tx, { patch: patch.instrumentId, existing: recorded.instrumentId, wallet, walletChanged: moved });
    // A new wallet, payment method or choice works the fee out again with the current rule; otherwise the recorded fee stays.
    const refigure = moved || applyFee !== recorded.applyFee || instrumentId !== recorded.instrumentId;
    if (date !== payment.date || refigure) {
      await assertNotOnClosedStatement(tx, 'expense', payment.expenseTransactionId);
      if (recorded.feeExpenseId) await assertNotOnClosedStatement(tx, 'expense', recorded.feeExpenseId);
    }
    const fee: ExpenseFee = refigure ? expenseFeeFor(wallet, payment.amount, applyFee, await instrumentOrNull(tx, instrumentId)) : { amount: recorded.feeAmount, rule: recorded.feeRule };
    // The wallet must hold what it pays now: all of it when it is a new wallet; on the same wallet, what it already paid is released.
    const what = `قسط الجمعية «${a.name}»`;
    const debit = Money.of(payment.amount).plus(fee.amount).toString();
    if (moved) await assertWalletCovers(tx, wallet, debit, what);
    else if (Money.of(fee.amount).gt(recorded.feeAmount)) await assertWalletCovers(tx, wallet, debit, what, Money.of(payment.amount).plus(recorded.feeAmount).toString());
    await repo.updatePaymentAndExpense(tx, payment, { date: patch.date, walletId: patch.walletId, notes: patch.notes, instrumentId: instrumentId !== recorded.instrumentId ? instrumentId : undefined });
    const description = (await tx.query<{ description: string | null }>('SELECT description FROM expense_transactions WHERE id = $1', [payment.expenseTransactionId])).rows[0]?.description;
    await recordFee(tx, payment.expenseTransactionId, { walletId, date, label: description || a.name }, applyFee, fee);
    return getAssociation(tx, id);
  });
}

/** The fee on a payment's expense (applied, amount, rule) and its «رسوم التحويل» row, kept equal (same wallet and date). */
async function recordFee(q: Queryable, expenseId: number, e: { walletId: number; date: string; label: string }, applyFee: boolean, fee: ExpenseFee): Promise<void> {
  await repo.setPaymentFee(q, expenseId, { applyFee, amount: fee.amount, rule: fee.rule });
  await syncFee(q, expenseId, e, fee);
}

/** A payment's fee row billed on a closed card statement is history, like the payment's expense. */
async function assertFeeNotBilled(q: Queryable, expenseId: number | null): Promise<void> {
  if (expenseId === null) return;
  const { feeExpenseId } = await repo.getPaymentFee(q, expenseId);
  if (feeExpenseId) await assertNotOnClosedStatement(q, 'expense', feeExpenseId);
}

/** Undo the most recent recorded payment (payment + its expense); a fully paid installment becomes partly paid or unpaid again. */
export function deletePayment(db: Database, id: number, paymentId: number): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    const payment = await repo.getPayment(tx, id, paymentId);
    if (!payment) throw new NotFoundError('القسط غير موجود');
    if (payment.reversedAt) throw new FinancialRuleError('INVALID_STATE', `${REVERSED}؛ تبقى في السجل ولا تُحذف`);
    if (payment.id !== (await repo.latestPaymentId(tx, id))) {
      throw new FinancialRuleError('INVALID_STATE', 'يمكن حذف آخر دفعة مسجلة فقط');
    }
    await assertNotOnClosedStatement(tx, 'expense', payment.expenseTransactionId ?? []);
    await assertFeeNotBilled(tx, payment.expenseTransactionId);
    // The expense's fee row goes with it (fee_for_expense_id cascades): the wallet gets amount + fee back.
    await repo.deletePaymentAndExpense(tx, payment);
    await refreshStatus(tx, id);
    return getAssociation(tx, id);
  });
}

/**
 * التراجع عن دفعة: reverse ONE payment of the latest installment, keeping it in
 * the history. Its expense (and its fee row) leaves the ledger, so its wallet gets exactly the
 * amount (+ fee) back and it stops counting as an expense; the installment and the
 * association are recomputed from the payments still active. The association
 * row is locked first, so of two concurrent reversals only one succeeds.
 */
export function reversePayment(db: Database, id: number, paymentId: number, input: AssociationPaymentReverse): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    const payment = await repo.getPayment(tx, id, paymentId);
    if (!payment) throw new NotFoundError(PAYMENT_NOT_FOUND);
    if (payment.reversedAt) throw new HttpError(409, 'CONFLICT', 'تم التراجع عن هذه الدفعة من قبل');
    if (payment.installmentNumber !== (await repo.latestActiveInstallment(tx, id))) throw new FinancialRuleError('INVALID_STATE', REVERSE_LATEST_FIRST);
    // The expense must still be the one the payment created; anything else is reported, never guessed at.
    const expense = payment.expenseTransactionId === null ? null : await repo.getPaymentExpense(tx, payment.expenseTransactionId);
    if (!expense || !Money.of(expense.amount).eq(payment.amount) || expense.walletId !== payment.walletId) {
      throw new FinancialRuleError(
        'INVALID_STATE',
        'المصروف المرتبط بهذه الدفعة غير موجود أو لا يطابقها في المبلغ أو المحفظة؛ لم يتم التراجع. راجع الدفعة والمصروف أولاً',
      );
    }
    await assertNotOnClosedStatement(tx, 'expense', expense.id);
    await assertFeeNotBilled(tx, expense.id);
    if (!(await repo.reversePayment(tx, payment, input.reason))) throw new HttpError(409, 'CONFLICT', 'تم التراجع عن هذه الدفعة من قبل');
    await refreshStatus(tx, id);
    return getAssociation(tx, id);
  });
}

// ---------------------------------------------------------------- write: payouts (استلام الجمعية)

/**
 * The "استلام جمعيات" income source: the system one, else a source the user
 * already has with that name, else a new system source.
 */
async function associationPayoutsSource(q: Queryable): Promise<number> {
  const system = async () =>
    (await q.query<{ id: number }>('SELECT id FROM income_sources WHERE is_system AND name = $1', [ASSOCIATION_PAYOUTS_SOURCE_NAME])).rows[0]?.id;
  const found = await system();
  if (found) return found;
  const existing = await findNameConflict(q, 'income_sources', ASSOCIATION_PAYOUTS_SOURCE_NAME, { includeArchived: false });
  if (existing) return existing.id;
  await q.query(`INSERT INTO income_sources (name, type, is_system) VALUES ($1, 'other', true) ON CONFLICT DO NOTHING`, [ASSOCIATION_PAYOUTS_SOURCE_NAME]);
  return (await system())!;
}

/**
 * Record one collection: the amount actually received becomes an income
 * record (under "استلام جمعيات", named after the association) in the chosen
 * wallet — that record is what moves the wallet — and the payout is linked
 * to it. Called inside the association's transaction, after the amount was
 * checked against what is left to receive.
 */
async function recordCollection(
  tx: Queryable,
  a: { id: number; name: string },
  input: { turnId: number | null; date: IsoDate; amount: string; walletId: number; notes: string | null; label: string; requestId?: string | undefined },
): Promise<void> {
  const income = await insertIncome(tx, {
    date: input.date,
    amount: input.amount,
    walletId: input.walletId,
    incomeSourceId: await associationPayoutsSource(tx),
    description: `استلام جمعية «${a.name}» — ${input.label}`,
    notes: input.notes,
  });
  await repo.insertPayout(tx, {
    associationId: a.id,
    turnId: input.turnId,
    date: input.date,
    amount: input.amount,
    walletId: input.walletId,
    notes: input.notes,
    incomeTransactionId: income.id,
    requestId: input.requestId ?? null,
  });
}

/**
 * A retried request (same requestId): the collection it recorded, unchanged —
 * never a second payout, wallet credit or income. A key already used for
 * another association is refused.
 */
async function retried(tx: Queryable, id: number, requestId: string | undefined): Promise<boolean> {
  if (!requestId) return false;
  const done = await repo.findPayoutByRequest(tx, requestId);
  if (!done) return false;
  if (done.associationId !== id) throw new FinancialRuleError('INVALID_INPUT', 'معرّف الطلب مستخدم لعملية أخرى', { field: 'requestId' });
  return true;
}

/**
 * Collect the pot (or part of it, e.g. a «فرد ونصف» share) without a turn.
 * Total collected ≤ total contributions. Booked as income of the amount
 * received (recordCollection), atomically with the payout.
 */
export function receivePayout(db: Database, id: number, input: AssociationPayoutCreate): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    if (await retried(tx, id, input.requestId)) return getAssociation(tx, id);
    const terms = termsOf(a);
    assertAssociationPayoutAllowed(terms, a.receivedAmount, input.amount);
    if (input.date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستلام لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    await requireWallet(tx, input.walletId, input.date);
    await recordCollection(tx, a, { turnId: null, date: input.date, amount: input.amount, walletId: input.walletId, notes: input.notes ?? null, label: 'استلام', requestId: input.requestId });
    return getAssociation(tx, id);
  });
}

/**
 * Collect ONE turn (one share's pot, or half for a half share): all of what
 * is left of it (the default) or part of it — several partial collections
 * until it is fully received, never more than what is left. Each one is
 * booked as income of the amount received, atomically with its payout; the
 * member's other turns stay as they are.
 */
export function collectTurn(db: Database, id: number, turnId: number, input: AssociationTurnCollect): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    const a = await repo.getAssociation(tx, id, true);
    if (!a) throw new NotFoundError(NOT_FOUND);
    if (await retried(tx, id, input.requestId)) return getAssociation(tx, id);
    const turn = turnsOf(a, await repo.listTurns(tx, [id]), await today()).find((t) => t.id === turnId);
    if (!turn) throw new NotFoundError('دور الاستلام غير موجود');
    assertTurnCollectable(turn);
    const amount = input.amount ?? turn.remainingAmount;
    if (Money.of(amount).gt(turn.remainingAmount)) {
      throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المتبقي لاستلام ${turn.label} (${Money.of(turn.remainingAmount).toString()})`, { field: 'amount' });
    }
    assertAssociationPayoutAllowed(termsOf(a), a.receivedAmount, amount);
    if (input.date < a.startDate) {
      throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستلام لا يمكن أن يسبق تاريخ بداية الجمعية', { field: 'date' });
    }
    await requireWallet(tx, input.walletId, input.date);
    await recordCollection(tx, a, {
      turnId,
      date: input.date,
      amount,
      walletId: input.walletId,
      notes: input.notes ?? `استلام ${turn.label} — ${turn.periodLabel}`,
      label: `${turn.label} — ${turn.periodLabel}`,
      requestId: input.requestId,
    });
    return getAssociation(tx, id);
  });
}

/** Undo a recorded payout: it and its income record leave together (the wallet loses exactly what it gained). */
export function deletePayout(db: Database, id: number, payoutId: number): Promise<AssociationDetail> {
  return db.transaction(async (tx) => {
    if (!(await repo.getAssociation(tx, id, true))) throw new NotFoundError(NOT_FOUND);
    const payout = await repo.getPayout(tx, id, payoutId);
    if (!payout) throw new NotFoundError('الاستلام غير موجود');
    await repo.deletePayout(tx, payoutId);
    if (payout.incomeTransactionId !== null) await tx.query('DELETE FROM income_transactions WHERE id = $1', [payout.incomeTransactionId]);
    return getAssociation(tx, id);
  });
}
