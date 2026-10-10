/**
 * Expense management. An expense decreases the wallet balance and counts
 * toward monthly/annual spending, category actuals, budget usage, daily
 * spending, the dashboard and reports — all derived at read time, so every
 * create / edit / delete is reflected immediately.
 */
import {
  type ExpenseCreate,
  type ExpenseListItem,
  type ExpenseListQuery,
  type ExpenseSummary,
  type ExpenseUpdate,
  FinancialRuleError,
  type Period,
  buildExpenseSummary,
  periodRange,
  resolveDateFilter,
  yearRange,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { insertExpense } from '../repositories/ledger.repo';
import * as repo from '../repositories/transactions.repo';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { requireCategory, requireWallet, requireWalletForEdit } from './guards';

function assertEditable(row: ExpenseListItem): void {
  if (row.linkedTo === 'association') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف ناتج عن قسط جمعية ويُدار من شاشة الجمعيات');
  }
  if (row.linkedTo === 'transfer') {
    throw new FinancialRuleError('LINKED_RECORD', 'هذا المصروف رسوم تحويل ويُدار من شاشة التحويلات (يتغير أو يُحذف مع التحويل)');
  }
}

export function listExpenses(q: Queryable, query: ExpenseListQuery) {
  return repo.listExpenses(q, {
    bounds: resolveDateFilter(query),
    walletId: query.walletId,
    refId: query.categoryId,
    search: query.search,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    page: query.page,
    pageSize: query.pageSize,
  });
}

export async function getExpense(q: Queryable, id: number): Promise<ExpenseListItem> {
  const row = await repo.getExpense(q, id);
  if (!row) throw new NotFoundError('المصروف غير موجود');
  return row;
}

export function createExpense(db: Database, input: ExpenseCreate): Promise<ExpenseListItem> {
  return db.transaction(async (tx) => {
    await requireWallet(tx, input.walletId, input.date);
    await requireCategory(tx, input.categoryId);
    const created = await insertExpense(tx, input);
    return getExpense(tx, created.id);
  });
}

export function updateExpense(db: Database, id: number, patch: ExpenseUpdate): Promise<ExpenseListItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getExpense(tx, id, true);
    if (!existing) throw new NotFoundError('المصروف غير موجود');
    assertEditable(existing);
    await assertNotOnClosedStatement(tx, 'expense', id);

    const walletId = patch.walletId ?? existing.walletId;
    const date = patch.date ?? existing.date;
    await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
    if (patch.categoryId !== undefined && patch.categoryId !== existing.categoryId) {
      await requireCategory(tx, patch.categoryId);
    }

    await repo.updateExpense(tx, id, patch);
    return getExpense(tx, id);
  });
}

export function deleteExpense(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await repo.getExpense(tx, id, true);
    if (!existing) throw new NotFoundError('المصروف غير موجود');
    assertEditable(existing);
    await assertNotOnClosedStatement(tx, 'expense', id);
    await repo.deleteExpense(tx, id);
  });
}

export async function getExpenseSummary(q: Queryable, period: Period): Promise<ExpenseSummary> {
  const range = periodRange(period);
  const [categories, wallets, daily, annualTotal, expenses] = await Promise.all([
    repo.categoryTotalsForPeriod(q, range, period),
    repo.walletTotalsInRange(q, 'expense_transactions', range),
    repo.dailyInRange(q, 'expense_transactions', range),
    repo.sumInRange(q, 'expense_transactions', yearRange(period.year)),
    repo.expensesForRanking(q, range),
  ]);
  return buildExpenseSummary({ period, categories, wallets, daily, annualTotal, expenses });
}
