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
import { readMemo } from '../lib/read-memo';
import { findIncomeByRequestId, insertIncomeOnce } from '../repositories/ledger.repo';
import * as repo from '../repositories/transactions.repo';
import { requireIncomeSource, requireWallet, requireWalletForEdit } from './guards';
import { type ReportView, currencyOnly, isAccountView } from './currency.service';
import { planForMonth } from './income-plan.service';
import { checkEditedInstrument, requireInstrumentFor } from './instruments.service';

function assertEditable(row: IncomeListItem): void {
  if (row.linkedTo === 'certificate') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا الدخل ناتج عن عائد شهادة بنكية ويُدار من شاشة الشهادات');
  }
  if (row.linkedTo === 'freelance') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا الدخل تحصيل من مشروع فريلانس ويُدار من شاشة الفريلانس (التراجع عن التحصيل يحذفه)');
  }
  if (row.linkedTo === 'association') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا الدخل استلام من جمعية ويُدار من شاشة الجمعيات (حذف الاستلام يحذفه)');
  }
}

export function listIncome(q: Queryable, query: IncomeListQuery) {
  return repo.listIncome(q, {
    bounds: resolveDateFilter(query),
    walletId: query.walletId,
    currency: query.currency,
    refId: query.incomeSourceId,
    instrumentId: query.instrumentId,
    search: query.search,
    tagIds: query.tagIds,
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
    // Any wallet: the income is in the wallet's currency.
    const wallet = await requireWallet(tx, input.walletId, input.date, undefined, { currency: 'any' });
    await requireIncomeSource(tx, input.incomeSourceId);
    // The instrument says how the money came in; the wallet's balance is the same with or without it.
    if (input.instrumentId) await requireInstrumentFor(tx, input.instrumentId, wallet);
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
    // Another wallet must be in the income's currency: its amount never changes currency.
    const wallet = await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId, existing.currency);
    await checkEditedInstrument(tx, { patch: patch.instrumentId, existing: existing.instrumentId, wallet, walletChanged: walletId !== existing.walletId });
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

/**
 * The month's income in a report view (default: the account's currency on
 * its own). Income plans are amounts in the account's currency, so they are
 * compared in its own view only.
 */
export async function getIncomeSummary(q: Queryable, period: Period, view?: ReportView): Promise<IncomeSummary> {
  return readMemo(`incomeSummary:${JSON.stringify([period, view ?? null])}`, () => readIncomeSummary(q, period, view));
}

async function readIncomeSummary(q: Queryable, period: Period, view?: ReportView): Promise<IncomeSummary> {
  const v = view ?? (await currencyOnly(q));
  const range = periodRange(period);
  const [sources, wallets, daily, annualTotal, monthPlan] = await Promise.all([
    repo.sourceTotalsForPeriod(q, range, period, v),
    repo.walletTotalsInRange(q, 'income_transactions', range, v),
    repo.dailyInRange(q, 'income_transactions', range, v),
    repo.sumInRange(q, 'income_transactions', yearRange(period.year), v),
    planForMonth(q, period.year, period.month),
  ]);
  const planned = isAccountView(v) ? sources : sources.map((s) => ({ ...s, expectedMonthlyAmount: null, periodPlan: null }));
  return buildIncomeSummary({ period, sources: planned, wallets, daily, annualTotal, monthPlan: isAccountView(v) ? monthPlan : null });
}
