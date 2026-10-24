/**
 * Income management. Income increases the wallet balance and counts toward
 * monthly/annual income, the dashboard, reports, income-plan actuals and the
 * savings rate. All of those are derived at read time from these rows, so
 * every create / edit / delete is reflected immediately.
 */
import {
  FinancialRuleError,
  type IncomeCreate,
  type IncomeListItem,
  type IncomeListQuery,
  type IncomeSummary,
  type IncomeUpdate,
  type Period,
  buildIncomeSummary,
  periodRange,
  resolveDateFilter,
  yearRange,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { findIncomeByRequestId, insertIncomeOnce } from '../repositories/ledger.repo';
import * as repo from '../repositories/transactions.repo';
import { requireIncomeSource, requireWallet, requireWalletForEdit } from './guards';
import { planForMonth } from './income-plan.service';

function assertEditable(row: IncomeListItem): void {
  if (row.linkedTo === 'certificate') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا الدخل ناتج عن عائد شهادة بنكية ويُدار من شاشة الشهادات');
  }
  if (row.linkedTo === 'freelance') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا الدخل تحصيل من مشروع فريلانس ويُدار من شاشة الفريلانس (التراجع عن التحصيل يحذفه)');
  }
}

export function listIncome(q: Queryable, query: IncomeListQuery) {
  return repo.listIncome(q, {
    bounds: resolveDateFilter(query),
    walletId: query.walletId,
    refId: query.incomeSourceId,
    search: query.search,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });
}

export async function getIncome(q: Queryable, id: number): Promise<IncomeListItem> {
  const row = await repo.getIncome(q, id);
  if (!row) throw new NotFoundError('عملية الدخل غير موجودة');
  return row;
}

export function createIncome(db: Database, input: IncomeCreate): Promise<IncomeListItem> {
  return db.transaction(async (tx) => {
    // A retry of a request already recorded returns that income as it is.
    if (input.requestId) {
      const existing = await findIncomeByRequestId(tx, input.requestId);
      if (existing) return getIncome(tx, existing);
    }
    await requireWallet(tx, input.walletId, input.date);
    await requireIncomeSource(tx, input.incomeSourceId);
    const { id } = await insertIncomeOnce(tx, input);
    return getIncome(tx, id);
  });
}

export function updateIncome(db: Database, id: number, patch: IncomeUpdate): Promise<IncomeListItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getIncome(tx, id, true);
    if (!existing) throw new NotFoundError('عملية الدخل غير موجودة');
    assertEditable(existing);

    const walletId = patch.walletId ?? existing.walletId;
    const date = patch.date ?? existing.date;
    await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
    if (patch.incomeSourceId !== undefined && patch.incomeSourceId !== existing.incomeSourceId) {
      await requireIncomeSource(tx, patch.incomeSourceId);
    }

    await repo.updateIncome(tx, id, patch);
    return getIncome(tx, id);
  });
}

export function deleteIncome(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await repo.getIncome(tx, id, true);
    if (!existing) throw new NotFoundError('عملية الدخل غير موجودة');
    assertEditable(existing);
    await repo.deleteIncome(tx, id);
  });
}

export async function getIncomeSummary(q: Queryable, period: Period): Promise<IncomeSummary> {
  const range = periodRange(period);
  const [sources, wallets, daily, annualTotal, monthPlan] = await Promise.all([
    repo.sourceTotalsForPeriod(q, range, period),
    repo.walletTotalsInRange(q, 'income_transactions', range),
    repo.dailyInRange(q, 'income_transactions', range),
    repo.sumInRange(q, 'income_transactions', yearRange(period.year)),
    planForMonth(q, period.year, period.month),
  ]);
  return buildIncomeSummary({ period, sources, wallets, daily, annualTotal, monthPlan });
}
