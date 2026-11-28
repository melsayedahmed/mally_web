import { describe, expect, it } from 'vitest';
import {
  buildAnnualReport,
  buildDashboardOverview,
  buildMonthlyReport,
  dailyTotals,
  evaluateBudget,
  budgetTotals,
  CSV_BOM,
  EMPTY_STOCK_INVESTMENTS,
  monthlyReportRows,
  neutralizeCsvCell,
  summarizeGoldPortfolio,
  toCsv,
} from '../src';

function overview(overrides: Partial<Parameters<typeof buildDashboardOverview>[0]> = {}) {
  const period = { year: 2026, month: 2 };
  return buildDashboardOverview({
    period,
    current: { income: '20000.00', expenses: '14000.00' },
    previous: { income: '18000.00', expenses: '15000.00' },
    activeWallets: [
      { walletId: 1, name: 'كاش', balance: '12000.00' },
      { walletId: 2, name: 'بنك', balance: '30000.50' },
    ],
    outstandingLoans: '2500.00',
    outstandingDebts: '4000.00',
    activeAssociationsRemaining: ['6000.00', '1500.00'],
    topExpenses: [],
    daily: dailyTotals({ start: '2026-02-01', end: '2026-02-28' }, [{ date: '2026-02-10', amount: '14000.00', count: 9 }]),
    expensesByCategory: [
      { id: 1, name: 'أكل', color: '#000000', amount: '9000.00', sharePercent: '64.29' },
      { id: 2, name: 'بنزين', color: '#000000', amount: '5000.00', sharePercent: '35.71' },
    ],
    budgetLines: [],
    budgetTotals: budgetTotals([evaluateBudget('8000', '9000'), evaluateBudget('6000', '5000')]),
    averageDailySpending: '500.00',
    incomeCount: 2,
    expenseCount: 9,
    gold: summarizeGoldPortfolio(
      [
        { weightGrams: '8', purchasePrice: '28800', goldPricePerGram: '3500', saleValue: '30400' },
        { weightGrams: '5', purchasePrice: '18500', goldPricePerGram: '3600', saleValue: null },
      ],
      '3750',
    ),
    // No silver unless a test adds it.
    silver: summarizeGoldPortfolio([], null),
    certificates: {
      count: 2,
      openCount: 1,
      totalPrincipal: '150000.00',
      totalExpectedReturns: '90000.00',
      totalMaturityValue: '240000.00',
      heldPrincipal: '100000.00',
      remainingReturns: '0.00',
      remainingValue: '100000.00',
      totalAnnualReturn: '0.00',
      totalReceivedReturns: '0.00',
      activeCount: 1,
      nearMaturityCount: 0,
      maturedCount: 0,
      redeemedCount: 1,
      nextReturn: null,
      overdueReturns: 0,
    },
    stocks: EMPTY_STOCK_INVESTMENTS,
    ...overrides,
  });
}

describe('monthly report', () => {
  const o = overview();
  const r = buildMonthlyReport(o);

  it('summary is exactly the dashboard figures', () => {
    expect(r.summary).toEqual({ totalIncome: o.kpis.monthlyIncome, totalExpenses: o.kpis.monthlyExpenses, net: o.kpis.net, savingsRatePercent: o.savings.ratePercent });
    expect(r.summary).toMatchObject({ totalIncome: '20000.00', totalExpenses: '14000.00', net: '6000.00', savingsRatePercent: '30.00' });
  });

  it('money: wallets, liquidity, investments and net position', () => {
    // gold: 28800 + 18500 invested + 1600 profit on the valued piece = 48900
    expect(o.investments.gold.estimatedCurrentValue).toBe('48900.00');
    expect(r.money.goldValue).toBe(o.investments.gold.estimatedCurrentValue);
    expect(r.money).toEqual({
      totalWalletBalance: '42000.50',
      creditCardDebt: '0.00', // no credit card in this fixture
      creditCardCredit: '0.00',
      availableLiquidity: '38000.50', // 42000.50 − 4000 debts
      goldValue: '48900.00',
      silverValue: '0.00',
      preciousMetalsValue: '48900.00',
      certificatesValue: '100000.00', // only certificates still held
      stocksValue: '0.00',
      cloudsValue: '0.00',
      investmentValue: '148900.00',
      assetsValue: '0.00',
      assetInstallments: '0.00', // no asset bought in installments
      totalAssets: '193400.50', // 42000.50 + 2500 loans + 148900
      totalLiabilities: '4000.00', // debts (no card debt)
      netFinancialPosition: '189400.50', // 42000.50 + 2500 + 148900 − 4000
    });
  });

  it('silver is its own investment line: added once to investments and the net position, never into gold', () => {
    // 1 kg of 999 at 40,000 paid, valued 45,000; 200 g of 925 without a price for its fineness → at cost (9,000).
    const silver = summarizeGoldPortfolio(
      [
        { weightGrams: '1000', purchasePrice: '40000', goldPricePerGram: null, saleValue: '45000' },
        { weightGrams: '200', purchasePrice: '9000', goldPricePerGram: null, saleValue: null },
      ],
      '45',
    );
    const withSilver = buildMonthlyReport(overview({ silver }));
    expect(withSilver.money).toMatchObject({
      goldValue: '48900.00', // unchanged
      silverValue: '54000.00', // 45000 + 9000 at cost
      preciousMetalsValue: '102900.00', // 48900 + 54000, once
      investmentValue: '202900.00', // 148900 + 54000
      netFinancialPosition: '243400.50', // 189400.50 + 54000
    });
    expect(overview({ silver }).investments.silver.unvaluedCount).toBe(1);
  });

  it('stock portfolios and savings clouds are investments — counted once, unrealized profit only as value', () => {
    const stocks = { ...EMPTY_STOCK_INVESTMENTS, portfolios: 1, value: '20000.00', holdingsValue: '18000.00', cash: '2000.00', unrealized: '3000.00', clouds: { count: 1, value: '3000.00', estimatedReturns: '45.00' } };
    const withStocks = buildMonthlyReport(overview({ stocks }));
    expect(withStocks.money).toMatchObject({ stocksValue: '20000.00', cloudsValue: '3000.00', investmentValue: '171900.00', netFinancialPosition: '212400.50' });
    // Income and the month's net never include unrealized profit.
    expect(withStocks.summary).toEqual(r.summary);
    expect(overview({ stocks }).investments.stocks).toEqual(stocks);
  });

  it('budget, loans, debts and associations come straight from the overview', () => {
    expect(r.budget).toMatchObject({ totalBudget: '14000.00', totalActual: '14000.00', totalRemaining: '0.00', overallUsagePercent: '100.00', overBudgetCount: 1 });
    expect(r.loans.outstanding).toBe('2500.00');
    expect(r.debts.outstanding).toBe('4000.00');
    expect(r.associations.remaining).toBe('7500.00');
  });

  it('key statistics', () => {
    expect(r.statistics).toEqual({
      highestSpendingCategory: { id: 1, name: 'أكل', amount: '9000.00', sharePercent: '64.29' },
      averageDailySpending: '500.00', // 14000 / 28 days
      totalTransactions: 11,
      incomeTransactions: 2,
      expenseTransactions: 9,
      daysInMonth: 28,
    });
  });

  it('a month without spending has no highest category', () => {
    expect(buildMonthlyReport(overview({ expensesByCategory: [] })).statistics.highestSpendingCategory).toBeNull();
  });
});

describe('exports', () => {
  it('CSV rows carry the report values unchanged', () => {
    const r = buildMonthlyReport(overview());
    const rows = monthlyReportRows(r);
    const value = (item: string) => rows.find((row) => row[1] === item)?.[2];
    expect(value('إجمالي الدخل')).toBe(r.summary.totalIncome);
    expect(value('الصافي')).toBe(r.summary.net);
    expect(value('صافي المركز المالي')).toBe(r.money.netFinancialPosition);
    expect(value('متوسط الصرف اليومي')).toBe(r.statistics.averageDailySpending);
  });

  it('toCsv quotes when needed and starts with a BOM for Excel', () => {
    const csv = toCsv([
      ['a', 'b,c'],
      ['قيمة "مقتبسة"', '1'],
    ]);
    expect(csv).toBe(CSV_BOM + 'a,"b,c"\r\n"قيمة ""مقتبسة""",1\r\n');
    expect(CSV_BOM.charCodeAt(0)).toBe(0xfeff);
  });

  it('neutralises spreadsheet formulas but keeps numbers numeric', () => {
    expect(neutralizeCsvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(neutralizeCsvCell('+1+1')).toBe("'+1+1");
    expect(neutralizeCsvCell('@cmd')).toBe("'@cmd");
    expect(neutralizeCsvCell('-cmd')).toBe("'-cmd");
    expect(neutralizeCsvCell('\tx')).toBe("'\tx");
    expect(neutralizeCsvCell('-7000.00')).toBe('-7000.00');
    expect(neutralizeCsvCell('100.10')).toBe('100.10');
    expect(neutralizeCsvCell('أكل')).toBe('أكل');
    expect(toCsv([['=1+1', '-5.00']])).toBe(CSV_BOM + "'=1+1,-5.00\r\n");
  });
});

describe('annual summary engine', () => {
  it('12 months, annual totals = sum of months, net = income − expenses', () => {
    const r = buildAnnualReport(2026, [
      { month: 1, totalIncome: '10000.10', totalExpenses: '8000.05' },
      { month: 6, totalIncome: '0', totalExpenses: '2500.00' },
      { month: 12, totalIncome: '15000.00', totalExpenses: '0' },
    ]);
    expect(r.months.map((m) => m.label)).toEqual(['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']);
    expect(r.months[0]).toMatchObject({ totalIncome: '10000.10', totalExpenses: '8000.05', net: '2000.05' });
    expect(r.months[5]).toMatchObject({ net: '-2500.00' });
    expect(r.totals).toMatchObject({ totalIncome: '25000.10', totalExpenses: '10500.05', net: '14500.05' });
  });
});
