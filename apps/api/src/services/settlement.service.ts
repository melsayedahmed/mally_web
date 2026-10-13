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
 */
import {
  FinancialRuleError,
  Money,
  type Period,
  type RepaymentCreate,
  type RepaymentUpdate,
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
  resolveDateFilter,
  settlementStatus,
  summarizeSettlement,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/settlements.repo';
import { type SettlementKind, type SettlementRow, SPECS } from '../repositories/settlements.repo';
import { assertNotOnClosedStatement } from './credit-card-guards';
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
    items: page.rows.map((r) => toItem(r, todayDate)),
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
  return { ...toItem(row, todayDate), repayments };
}

export async function getOverview(q: Queryable, kind: SettlementKind, period: Period): Promise<SettlementOverview> {
  const [positions, flows, todayDate] = await Promise.all([
    repo.allPositions(q, kind),
    repo.periodFlows(q, kind, periodRange(period)),
    today(),
  ]);
  return {
    outstanding: outstandingOf(positions),
    openCount: positions.filter((p) => p.status === 'open').length,
    overdueCount: positions.filter((p) => isOverdue(p.dueDate, p.status, todayDate)).length,
    settledCount: positions.filter((p) => p.status === 'settled').length,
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
  date: string;
  personName: string;
  /** Creation only; true when not given. */
  affectsWallet?: boolean;
  walletId: number | null;
  principal: string;
  dueDate: string | null;
  notes: string | null;
}

export function createSettlement(db: Database, kind: SettlementKind, input: SettlementInput): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const affectsWallet = input.affectsWallet ?? true;
    if (affectsWallet) {
      if (!input.walletId) throw new FinancialRuleError('INVALID_INPUT', 'اختر المحفظة', { field: 'walletId' });
      await requireWallet(tx, input.walletId, input.date);
    }
    const id = await repo.insertSettlement(tx, kind, {
      date: input.date,
      [SPECS[kind].personColumn]: input.personName,
      affects_wallet: affectsWallet,
      wallet_id: affectsWallet ? input.walletId : null,
      principal: input.principal,
      due_date: input.dueDate,
      notes: input.notes,
      status: 'open',
    });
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
    const dueDate = patch.dueDate === undefined ? existing.dueDate : patch.dueDate;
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

    await repo.updateSettlement(tx, kind, id, {
      date: patch.date,
      [SPECS[kind].personColumn === 'borrower_name' ? 'borrowerName' : 'lenderName']: patch.personName,
      walletId: patch.walletId,
      principal: patch.principal,
      dueDate: patch.dueDate,
      notes: patch.notes,
      status: settlementStatus(principal, settled),
    });
    return getSettlement(tx, kind, id);
  });
}

/** Deletes the record and its repayments together, reversing every wallet effect. */
export function deleteSettlement(db: Database, kind: SettlementKind, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.lockSettlement(tx, kind, id))) throw new NotFoundError(LABELS[kind].notFound);
    if (kind === 'loan') await assertNotOnClosedStatement(tx, 'loan_given', id);
    else await assertNotOnClosedStatement(tx, 'debt_repayment', await repo.repaymentIds(tx, kind, id));
    await repo.deleteSettlement(tx, kind, id);
  });
}

// ---------------------------------------------------------------- write: repayments

export function addRepayment(db: Database, kind: SettlementKind, id: number, input: RepaymentCreate): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const parent = await repo.lockSettlement(tx, kind, id);
    if (!parent) throw new NotFoundError(LABELS[kind].notFound);
    if (input.date < parent.date) {
      throw new FinancialRuleError('INVALID_INPUT', LABELS[kind].repaymentDateRule, { field: 'date' });
    }
    await requireWallet(tx, input.walletId, input.date);
    applyRepayment(kind)(parent.principal, await repo.sumRepayments(tx, kind, id), input.amount);
    await repo.insertRepayment(tx, kind, id, input);
    await refreshStatus(tx, kind, id, parent.principal);
    return getSettlement(tx, kind, id);
  });
}

export function updateRepayment(
  db: Database,
  kind: SettlementKind,
  id: number,
  repaymentId: number,
  patch: RepaymentUpdate,
): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const parent = await repo.lockSettlement(tx, kind, id);
    if (!parent) throw new NotFoundError(LABELS[kind].notFound);
    const existing = await repo.getRepayment(tx, kind, id, repaymentId);
    if (!existing) throw new NotFoundError(LABELS[kind].repaymentNotFound);

    const date = patch.date ?? existing.date;
    const walletId = patch.walletId ?? existing.walletId;
    if (kind === 'debt' && (date !== existing.date || walletId !== existing.walletId || (patch.amount !== undefined && !Money.of(patch.amount).eq(existing.amount)))) {
      await assertNotOnClosedStatement(tx, 'debt_repayment', repaymentId);
    }
    if (date < parent.date) throw new FinancialRuleError('INVALID_INPUT', LABELS[kind].repaymentDateRule, { field: 'date' });
    await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
    if (patch.amount !== undefined) {
      applyRepayment(kind)(parent.principal, await repo.sumRepayments(tx, kind, id, repaymentId), patch.amount);
    }
    await repo.updateRepayment(tx, kind, repaymentId, { ...patch });
    await refreshStatus(tx, kind, id, parent.principal);
    return getSettlement(tx, kind, id);
  });
}

export function deleteRepayment(db: Database, kind: SettlementKind, id: number, repaymentId: number): Promise<SettlementDetail> {
  return db.transaction(async (tx) => {
    const parent = await repo.lockSettlement(tx, kind, id);
    if (!parent) throw new NotFoundError(LABELS[kind].notFound);
    if (!(await repo.getRepayment(tx, kind, id, repaymentId))) throw new NotFoundError(LABELS[kind].repaymentNotFound);
    if (kind === 'debt') await assertNotOnClosedStatement(tx, 'debt_repayment', repaymentId);
    await repo.deleteRepayment(tx, kind, repaymentId);
    await refreshStatus(tx, kind, id, parent.principal);
    return getSettlement(tx, kind, id);
  });
}
