/**
 * Dashboard and reports. Every monthly view (dashboard, monthly report,
 * budget, current-month transactions) goes through `periodRange` and these
 * functions — monthly logic exists in exactly one place.
 *
 * Every figure is in a report view (currency.service): by default the
 * account's currency on its own — exactly the reports as they were for an
 * account in one currency.
 */
import {
  type AnnualReport,
  type MonthlySummary,
  type Period,
  buildAnnualReport,
  buildMonthlySummary,
  monthlyObligations,
  periodRange,
  resolveCategoryBudgets,
  totalOutstanding,
  viewFactor,
  yearRange,
  Money,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type LedgerEntry, listLedger } from '../repositories/ledger.repo';
import { settlementTotalsAsOf } from '../repositories/obligations.repo';
import * as reporting from '../repositories/reporting.repo';
import { getMonthlyObligations } from './associations.service';
import { type ReportView, accountFactor, currencyOnly, isAccountView, viewInfo } from './currency.service';
import { listWalletsWithBalances } from './wallet.service';

export async function getMonthlySummary(q: Queryable, period: Period, view?: ReportView): Promise<MonthlySummary & { view: ReturnType<typeof viewInfo> }> {
  const v = view ?? (await currencyOnly(q));
  const range = periodRange(period);
  const accountIn = accountFactor(v);
  const [incomeBySource, expensesByCategory, budgetSources, wallets, loans, debts, obligations] = await Promise.all([
    reporting.incomeBySourceInRange(q, range, v),
    reporting.expensesByCategoryInRange(q, range, v),
    reporting.categoryBudgetSources(q, period),
    listWalletsWithBalances(q, { asOf: range.end }),
    settlementTotalsAsOf(q, 'loans', range.end),
    settlementTotalsAsOf(q, 'debts', range.end),
    getMonthlyObligations(q, period),
  ]);
  // Loans, debts and association obligations are in the account's currency.
  const inView = (amount: string) => (accountIn ? Money.of(amount).times(accountIn).toString() : '0.00');

  return {
    ...buildMonthlySummary({
      period,
      incomeBySource,
      expensesByCategory,
      // Resolved at read time, so a changed category budget applies immediately (in the account's own view only).
      budgets: isAccountView(v) ? resolveCategoryBudgets(budgetSources) : [],
      // Archived wallets still count toward cash if they hold money; each in the view's currency.
      walletBalances: wallets
        .filter((w) => w.status !== 'archived' || w.balance.balance !== '0.00')
        .flatMap((w) => {
          const f = viewFactor(v, w.currency);
          return f ? [{ walletId: w.id, name: w.name, balance: Money.of(w.balance.balance).times(f).toString() }] : [];
        }),
      outstandingLoans: inView(totalOutstanding([loans])),
      outstandingDebts: inView(totalOutstanding([debts])),
      obligations: accountIn?.eq(1) ? obligations : monthlyObligations([], period),
    }),
    view: viewInfo(v),
  };
}

export async function getAnnualReport(q: Queryable, year: number, view?: ReportView): Promise<AnnualReport & { view: ReturnType<typeof viewInfo> }> {
  const v = view ?? (await currencyOnly(q));
  return { ...buildAnnualReport(year, await reporting.monthlyTotalsForYear(q, yearRange(year), v)), view: viewInfo(v) };
}

/** Every movement of the month, each in its own wallet's currency (never converted). */
export function getPeriodLedger(q: Queryable, period: Period, walletId?: number): Promise<LedgerEntry[]> {
  return listLedger(q, periodRange(period), { walletId });
}
