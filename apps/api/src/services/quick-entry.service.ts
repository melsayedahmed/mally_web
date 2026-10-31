/**
 * Quick entry from the home-screen widget of a linked device.
 *
 * Nothing financial is worked out here: an entry is created by the same
 * services as the app's own form (createExpense / createIncome — wallet and
 * category / source rules, the wallet's fee, the requestId that makes a
 * retry return the first record), inside the account's request transaction
 * (row-level security). Balances, budgets and reports read those rows like
 * any other; budget threshold notices follow the request as usual.
 * The context lists only what a new entry may use (active wallets,
 * categories and sources), with figures formatted in the account's language
 * and currency.
 */
import {
  type DateRange,
  type QuickEntry,
  type QuickEntryContext,
  type QuickEntryResult,
  type QuickEntrySummary,
  Money,
  currencySymbol,
  currentPeriod,
  formatMoney,
  nextDay,
  periodRange,
  t,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { requestDisplay } from '../lib/display';
import * as ref from '../repositories/reference.repo';
import { findIncomeByRequestId } from '../repositories/ledger.repo';
import { findExpenseByRequestId, sumInRange } from '../repositories/transactions.repo';
import { getMonthlyBudget } from './budget.service';
import { createExpense } from './expense.service';
import { createIncome } from './income.service';
import { currencyOnly } from './currency.service';
import { getWalletWithBalance, listWalletsWithBalances } from './wallet.service';

/** Today's and the month's spending in the account's currency (its budgets are in it). */
async function summary(q: Queryable): Promise<QuickEntrySummary> {
  const day = today();
  const period = currentPeriod();
  const todayRange: DateRange = { start: day, end: day, endExclusive: nextDay(day) };
  const view = await currencyOnly(q);
  const [todayExpenses, monthExpenses, budget] = await Promise.all([
    sumInRange(q, 'expense_transactions', todayRange, view),
    sumInRange(q, 'expense_transactions', periodRange(period), view),
    getMonthlyBudget(q, period),
  ]);
  const budgeted = budget.totals.budgetedCount > 0;
  return {
    today: day,
    todayExpenses,
    todayExpensesText: formatMoney(todayExpenses),
    monthExpenses,
    monthExpensesText: formatMoney(monthExpenses),
    monthBudget: budgeted ? budget.totals.totalBudget : null,
    monthBudgetRemaining: budgeted ? budget.totals.totalRemaining : null,
    monthBudgetRemainingText: budgeted ? formatMoney(budget.totals.totalRemaining) : null,
  };
}

export async function getContext(q: Database): Promise<QuickEntryContext> {
  const display = requestDisplay();
  const [wallets, categories, sources, sum] = await Promise.all([
    listWalletsWithBalances(q, { status: 'active' }),
    ref.listCategories(q, 'active'),
    ref.listIncomeSources(q, 'active'),
    summary(q),
  ]);
  return {
    language: display.lang,
    currencyCode: display.currency,
    currencySymbol: currencySymbol(),
    wallets: wallets.map((w) => ({
      id: w.id,
      name: w.name,
      type: w.type,
      currency: w.currency,
      balance: w.balance.balance,
      balanceText: formatMoney(w.balance.balance, { currency: w.currency }),
      openingDate: w.openingDate,
      feeEnabled: !!w.transferFeeEnabled,
    })),
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    incomeSources: sources.map((s) => ({ id: s.id, name: s.name })),
    summary: sum,
  };
}

/** Save one entry. A repeated requestId returns the first record with created = false (nothing is added). */
export async function addEntry(db: Database, input: QuickEntry): Promise<QuickEntryResult> {
  const date = input.date ?? today();
  const common = { date, amount: input.amount, walletId: input.walletId, description: null, notes: input.notes, requestId: input.requestId };
  // Inside the request transaction: whether this entry was saved by an earlier attempt.
  const created = (input.kind === 'expense' ? await findExpenseByRequestId(db, input.requestId) : await findIncomeByRequestId(db, input.requestId)) === null;
  let result: { id: number; date: string; amount: string; fee: string; label: string };
  if (input.kind === 'expense') {
    // The fee follows the wallet's own rule, as in the app's form (on unless the user turns it off; none without a rule).
    const e = await createExpense(db, { ...common, categoryId: input.categoryId, applyFee: input.applyFee ?? true });
    result = { id: e.id, date: e.date, amount: e.amount, fee: e.feeAmount, label: e.categoryName };
  } else {
    const i = await createIncome(db, { ...common, incomeSourceId: input.incomeSourceId });
    result = { id: i.id, date: i.date, amount: i.amount, fee: '0.00', label: i.incomeSourceName };
  }
  const [wallet, sum] = await Promise.all([getWalletWithBalance(db, input.walletId), summary(db)]);
  // The entry is in its wallet's currency.
  const inWallet = (v: string) => formatMoney(v, { currency: wallet.currency });
  const amountText = inWallet(result.amount);
  const feeText = Money.of(result.fee).isPositive() ? ` (+ ${inWallet(result.fee)})` : '';
  const message =
    input.kind === 'expense'
      ? t('تم تسجيل المصروف: {0}{1} — {2}', [amountText, feeText, result.label])
      : t('تم تسجيل الدخل: {0} — {1}', [amountText, result.label]);
  return {
    created,
    kind: input.kind,
    id: result.id,
    date: result.date,
    amount: result.amount,
    fee: result.fee,
    message,
    walletBalanceText: inWallet(wallet.balance.balance),
    summary: sum,
  };
}
