import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;
let salary: number;
let food: number;
let fuel: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'خزنة', '1000.00', '2025-01-01');
  bank = await createWallet(ctx, 'حساب', '50000.00', '2025-01-01');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
});
afterEach(() => ctx.close());

const income = (amount: string, date: string, walletId = cash) => ctx.post('/api/income', { date, amount, walletId, incomeSourceId: salary });
const expense = (amount: string, date: string, categoryId = food, walletId = cash) => ctx.post('/api/expenses', { date, amount, walletId, categoryId });
const overview = async (year: number, month: number) => (await ctx.get(`/api/dashboard/overview?year=${year}&month=${month}`)).body.data;
const report = async (year: number, month: number) => (await ctx.get(`/api/reports/monthly?year=${year}&month=${month}`)).body.data;
const annual = async (year: number) => (await ctx.get(`/api/reports/annual?year=${year}`)).body.data;

async function seedYear() {
  await income('8000', '2026-01-01');
  await expense('3000.40', '2026-01-15');
  await income('10000', '2026-03-01');
  await income('500.50', '2026-03-31');
  await expense('2500', '2026-03-05');
  await expense('1200.25', '2026-03-20', fuel);
  await expense('7000', '2026-07-07', food, bank); // deficit month
  await income('12000', '2026-12-01', bank);
  await expense('0.10', '2026-12-31');
  await income('999', '2025-12-31'); // other years must not leak in
  await expense('111', '2027-01-01');
}

describe('monthly report = dashboard', () => {
  beforeEach(seedYear);

  it('dashboard monthly totals equal monthly report totals for every month of the year', async () => {
    for (let month = 1; month <= 12; month++) {
      const [o, r] = await Promise.all([overview(2026, month), report(2026, month)]);
      expect(r.summary).toEqual({
        totalIncome: o.kpis.monthlyIncome,
        totalExpenses: o.kpis.monthlyExpenses,
        net: o.kpis.net,
        savingsRatePercent: o.savings.ratePercent,
      });
      expect(r.money.totalWalletBalance).toBe(o.kpis.totalWalletBalance);
      expect(r.loans.outstanding).toBe(o.kpis.outstandingLoans);
      expect(r.debts.outstanding).toBe(o.kpis.outstandingDebts);
      expect(r.associations.remaining).toBe(o.kpis.associationRemaining);
      expect(r.label).toBe(o.label);
    }
  });

  it('summary: income, expenses, net = income − expenses', async () => {
    expect((await report(2026, 3)).summary).toMatchObject({ totalIncome: '10500.50', totalExpenses: '3700.25', net: '6800.25' });
    expect((await report(2026, 7)).summary).toMatchObject({ totalIncome: '0.00', totalExpenses: '7000.00', net: '-7000.00', savingsRatePercent: null });
  });

  it('monthly report figures match the module summaries (income, expenses, budget)', async () => {
    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '2000' });
    await ctx.patch(`/api/categories/${fuel}`, { monthlyBudget: '1500' });
    const r = await report(2026, 3);
    const inc = (await ctx.get('/api/income/summary?year=2026&month=3')).body.data;
    const exp = (await ctx.get('/api/expenses/summary?year=2026&month=3')).body.data;
    const budget = (await ctx.get('/api/budgets?year=2026&month=3')).body.data;
    expect(r.summary.totalIncome).toBe(inc.total);
    expect(r.summary.totalExpenses).toBe(exp.total);
    expect(r.statistics.averageDailySpending).toBe(exp.dailyAverage);
    expect(r.budget).toMatchObject(budget.totals);
    expect(r.budget).toMatchObject({ totalBudget: '3500.00', totalActual: '3700.25', overBudgetCount: 1 });
    expect(r.budget.overBudgetCategories).toEqual([{ categoryId: food, name: 'أكل', budget: '2000.00', actual: '2500.00', usagePercent: '125.00' }]);
  });

  it('key statistics: highest category, average daily spending, transaction count', async () => {
    const r = await report(2026, 3);
    expect(r.statistics.highestSpendingCategory).toMatchObject({ id: food, name: 'أكل', amount: '2500.00' });
    expect(r.statistics).toMatchObject({
      averageDailySpending: '119.36', // 3700.25 / 31
      totalTransactions: 4,
      incomeTransactions: 2,
      expenseTransactions: 2,
      daysInMonth: 31,
    });
    const empty = await report(2026, 5);
    expect(empty.statistics).toMatchObject({ highestSpendingCategory: null, averageDailySpending: '0.00', totalTransactions: 0, daysInMonth: 31 });
  });

  it('money: liquidity, investments and net financial position', async () => {
    await ctx.post('/api/loans', { date: '2026-02-01', borrowerName: 'سارة', walletId: bank, principal: '300' });
    await ctx.post('/api/debts', { date: '2026-02-01', lenderName: 'محمد', walletId: cash, principal: '2000' });
    await ctx.post('/api/gold', { date: '2026-03-10', weightGrams: '8', purchasePrice: '28800', goldPricePerGram: '3500', walletId: bank });
    await ctx.put('/api/gold/weight-prices', { weightGrams: '8', salePrice: '30400' });
    await ctx.post('/api/certificates', { certificateNumber: 'C1', principal: '100000', annualRatePercent: '27', maturityDate: addMonths(today(), 24), durationYears: 3 });
    await ctx.post('/api/associations', { name: 'أ', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', currentInstallment: 4 });

    const [o, r] = await Promise.all([overview(2026, 3), report(2026, 3)]);
    const wallets = o.kpis.totalWalletBalance;
    expect(r.money.totalWalletBalance).toBe(wallets);
    expect(r.money.goldValue).toBe('30400.00');
    expect(r.money.certificatesValue).toBe('100000.00');
    expect(r.money.investmentValue).toBe('130400.00');
    const n = (s: string) => Math.trunc(Number(s) * 100);
    expect(n(r.money.availableLiquidity)).toBe(n(wallets) - 200000);
    expect(n(r.money.netFinancialPosition)).toBe(n(wallets) + 30000 + 13040000 - 200000);
    expect(r.loans.outstanding).toBe('300.00');
    expect(r.debts.outstanding).toBe('2000.00');
    expect(r.associations.remaining).toBe('6000.00');
  });

  it('CSV export carries exactly the report values', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/reports/monthly/export.csv?year=2026&month=3' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('monthly-report-2026-03.csv');
    expect(res.body.charCodeAt(0)).toBe(0xfeff); // UTF-8 BOM so Excel reads Arabic
    const lines = res.body.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('القسم,البند,القيمة');
    const r = await report(2026, 3);
    expect(lines).toContain(`الملخص,إجمالي الدخل,${r.summary.totalIncome}`);
    expect(lines).toContain(`الملخص,إجمالي المصروفات,${r.summary.totalExpenses}`);
    expect(lines).toContain(`الملخص,الصافي,${r.summary.net}`);
    expect(lines).toContain(`إحصائيات,عدد العمليات,4`);
  });

  it('validates the period', async () => {
    expect((await ctx.get('/api/reports/monthly?year=2026&month=13')).status).toBe(400);
    expect((await ctx.get('/api/reports/monthly/export.csv')).status).toBe(400);
  });
});

describe('annual financial summary', () => {
  beforeEach(seedYear);

  it('all 12 months equal the per-month dashboard figures', async () => {
    const a = await annual(2026);
    expect(a.months).toHaveLength(12);
    expect(a.months.map((m: { month: number }) => m.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const m of a.months) {
      const o = await overview(2026, m.month);
      expect([m.totalIncome, m.totalExpenses, m.net]).toEqual([o.kpis.monthlyIncome, o.kpis.monthlyExpenses, o.kpis.net]);
    }
    expect(a.months[0]).toMatchObject({ label: 'يناير', totalIncome: '8000.00', totalExpenses: '3000.40', net: '4999.60' });
    expect(a.months[1]).toMatchObject({ totalIncome: '0.00', totalExpenses: '0.00', net: '0.00' });
    expect(a.months[6]).toMatchObject({ net: '-7000.00' });
    expect(a.months[11]).toMatchObject({ totalIncome: '12000.00', totalExpenses: '0.10', net: '11999.90' });
  });

  it('annual totals are the sum of the 12 months; net = income − expenses', async () => {
    expect((await annual(2026)).totals).toMatchObject({ totalIncome: '30500.50', totalExpenses: '13700.75', net: '16799.75' });
  });

  it('changing the selected year changes every figure', async () => {
    const y2025 = await annual(2025);
    expect(y2025.year).toBe(2025);
    expect(y2025.totals).toMatchObject({ totalIncome: '999.00', totalExpenses: '0.00', net: '999.00' });
    expect(y2025.months[11].totalIncome).toBe('999.00');
    const y2027 = await annual(2027);
    expect(y2027.totals).toMatchObject({ totalIncome: '0.00', totalExpenses: '111.00', net: '-111.00' });
    const y2030 = await annual(2030);
    expect(y2030.months.every((m: { net: string }) => m.net === '0.00')).toBe(true);
    expect((await ctx.get('/api/reports/annual')).status).toBe(400);
  });
});
