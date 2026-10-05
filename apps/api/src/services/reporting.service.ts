/**
 * Dashboard and reports. Every monthly view (dashboard, monthly report,
 * budget, current-month transactions) goes through `periodRange` and these
 * functions — monthly logic exists in exactly one place.
 */
import {
  type AnnualReport,
  type MonthlySummary,
  type Period,
  buildAnnualReport,
  buildMonthlySummary,
  periodRange,
  resolveCategoryBudgets,
  totalOutstanding,
  yearRange,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type LedgerEntry, listLedger } from '../repositories/ledger.repo';
import { settlementTotalsAsOf } from '../repositories/obligations.repo';
import * as reporting from '../repositories/reporting.repo';
import { getMonthlyObligations } from './associations.service';
import { listWalletsWithBalances } from './wallet.service';

export async function getMonthlySummary(q: Queryable, period: Period): Promise<MonthlySummary> {
  const range = periodRange(period);
  const [incomeBySource, expensesByCategory, budgetSources, wallets, loans, debts, obligations] = await Promise.all([
    reporting.incomeBySourceInRange(q, range),
    reporting.expensesByCategoryInRange(q, range),
    reporting.categoryBudgetSources(q, period),
    listWalletsWithBalances(q, { asOf: range.end }),
    settlementTotalsAsOf(q, 'loans', range.end),
    settlementTotalsAsOf(q, 'debts', range.end),
    getMonthlyObligations(q, period),
  ]);

  return buildMonthlySummary({
    period,
    incomeBySource,
    expensesByCategory,
    // Resolved at read time, so a changed category budget applies immediately.
    budgets: resolveCategoryBudgets(budgetSources),
    // Archived wallets still count toward cash if they hold money.
    walletBalances: wallets
      .filter((w) => w.status !== 'archived' || w.balance.balance !== '0.00')
      .map((w) => ({ walletId: w.id, name: w.name, balance: w.balance.balance })),
    outstandingLoans: totalOutstanding([loans]),
    outstandingDebts: totalOutstanding([debts]),
    obligations,
  });
}

export async function getAnnualReport(q: Queryable, year: number): Promise<AnnualReport> {
  return buildAnnualReport(year, await reporting.monthlyTotalsForYear(q, yearRange(year)));
}

export function getPeriodLedger(q: Queryable, period: Period, walletId?: number): Promise<LedgerEntry[]> {
  return listLedger(q, periodRange(period), { walletId });
}
