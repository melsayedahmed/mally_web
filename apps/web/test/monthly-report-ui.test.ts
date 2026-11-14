/** The monthly report's money section: its parts add up to the investment total (stocks and clouds were missing), and it says the values are today's. */
import { type MonthlyReport, Money, initialSelectedPeriod, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { MonthlyReportPage } from '../src/pages/MonthlyReportPage';
import { PeriodProvider } from '../src/state/period';

const money = { totalWalletBalance: '10000.00', creditCardDebt: '0.00', creditCardCredit: '0.00', totalAssets: '45000.00', totalLiabilities: '1000.00', availableLiquidity: '9000.00', goldValue: '5000.00', silverValue: '0.00', preciousMetalsValue: '5000.00', certificatesValue: '20000.00', stocksValue: '7000.00', cloudsValue: '3000.00', assetsValue: '0.00' };
const investmentValue = Money.sum([money.goldValue, money.silverValue, money.certificatesValue, money.stocksValue, money.cloudsValue]).toString();
const REPORT = {
  period: { year: 2026, month: 10 },
  label: 'أكتوبر 2026',
  range: { start: '2026-10-01', end: '2026-10-31' },
  summary: { totalIncome: '30000.00', totalExpenses: '3000.00', net: '27000.00', savingsRatePercent: '90.00' },
  money: { ...money, investmentValue, netFinancialPosition: '44000.00' },
  budget: { totalBudget: '0.00', totalActual: '0.00', totalRemaining: '0.00', overallUsagePercent: null, overallStatus: 'ok', budgetedCount: 0, overBudgetCount: 0, overBudgetCategories: [] },
  loans: { outstanding: '0.00' },
  debts: { outstanding: '1000.00' },
  associations: { remaining: '0.00' },
  statistics: { highestSpendingCategory: null, averageDailySpending: '96.77', totalTransactions: 2, incomeTransactions: 1, expenseTransactions: 1, daysInMonth: 31 },
} as unknown as MonthlyReport;

function render() {
  const qc = new QueryClient();
  const p = initialSelectedPeriod(null);
  qc.setQueryData(['reports', 'monthly', p.year, p.month, {}], REPORT);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(MemoryRouter, null, createElement(PeriodProvider, null, createElement(MonthlyReportPage))))),
  );
}

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('monthly report money section', () => {
  it('lists every part of the investment value, says the values are today’s, and links the other reports', () => {
    const html = render();
    expect(html).toContain('— البورصة');
    expect(html).toContain('— سحابات الادخار');
    expect(html).toContain('القيم الحالية اليوم وليست في نهاية الشهر المحدد');
    expect(html).toContain('data-reports-tabs');
    expect(investmentValue).toBe('35000.00');
  });

  it('in English', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render();
    for (const s of ['— Stocks', '— Savings clouds', 'Gold + silver + outstanding certificates + stocks + savings clouds', 'Accurate financial reports']) expect(html).toContain(s);
  });
});
