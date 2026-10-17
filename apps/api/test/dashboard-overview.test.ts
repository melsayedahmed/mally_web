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
  bank = await createWallet(ctx, 'حساب', '5000.00', '2025-01-01');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
});
afterEach(() => ctx.close());

const income = (amount: string, date: string, walletId = cash) => ctx.post('/api/income', { date, amount, walletId, incomeSourceId: salary });
const expense = (amount: string, date: string, categoryId = food, walletId = cash) => ctx.post('/api/expenses', { date, amount, walletId, categoryId });
const overview = async (year = 2026, month = 3) => (await ctx.get(`/api/dashboard/overview?year=${year}&month=${month}`)).body.data;

describe('monthly KPIs follow the selected month/year', () => {
  beforeEach(async () => {
    await income('8000', '2026-02-01');
    await expense('6000', '2026-02-10');
    await income('10000', '2026-03-01');
    await income('500.50', '2026-03-31');
    await expense('2500', '2026-03-05');
    await expense('1200.25', '2026-03-20', fuel);
    await expense('999', '2026-04-01');
  });

  it('KPI 1–3: monthly income, monthly expenses, net', async () => {
    expect((await overview()).kpis).toMatchObject({ monthlyIncome: '10500.50', monthlyExpenses: '3700.25', net: '6800.25' });
  });

  it('changing month/year updates every monthly section', async () => {
    const feb = await overview(2026, 2);
    expect(feb.label).toBe('فبراير 2026');
    expect(feb.kpis).toMatchObject({ monthlyIncome: '8000.00', monthlyExpenses: '6000.00', net: '2000.00' });
    expect(feb.savings).toMatchObject({ ratePercent: '25.00' });
    expect(feb.topExpenses.map((t: { amount: string }) => t.amount)).toEqual(['6000.00']);
    expect(feb.calendar.weeks.flat().filter(Boolean)).toHaveLength(28);
    expect(feb.previousLabel).toBe('يناير 2026');

    const apr = await overview(2026, 4);
    expect(apr.kpis).toMatchObject({ monthlyIncome: '0.00', monthlyExpenses: '999.00' });
    expect(apr.calendar.weeks.flat().filter(Boolean)).toHaveLength(30);

    const jan2027 = await overview(2027, 1);
    expect(jan2027.kpis.monthlyIncome).toBe('0.00');
    expect(jan2027.previousLabel).toBe('ديسمبر 2026');
  });

  it('savings and savings rate; income 0 → no rate', async () => {
    expect((await overview()).savings).toEqual({ savings: '6800.25', ratePercent: '64.76', state: 'surplus', deficit: null });
    expect((await overview(2026, 4)).savings).toMatchObject({ ratePercent: null, state: 'deficit', deficit: '999.00' });
  });

  it('compares with the previous month', async () => {
    const by = Object.fromEntries((await overview()).comparison.map((c: { key: string }) => [c.key, c]));
    expect(by.income).toMatchObject({ current: '10500.50', previous: '8000.00', change: '2500.50', changePercent: '31.26', direction: 'up', favorable: true });
    expect(by.expenses).toMatchObject({ current: '3700.25', previous: '6000.00', direction: 'down', favorable: true });
    expect(by.savings).toMatchObject({ current: '6800.25', previous: '2000.00', direction: 'up' });
    expect(by.savingsRate).toMatchObject({ current: '64.76', previous: '25.00', change: '39.76' });
  });

  it('top 5 expenses of the month', async () => {
    for (const [a, d] of [['50', '2026-03-02'], ['75', '2026-03-03'], ['10', '2026-03-04'], ['3000', '2026-03-06']] as const) await expense(a, d);
    const top = (await overview()).topExpenses;
    expect(top.map((t: { rank: number; amount: string }) => [t.rank, t.amount])).toEqual([
      [1, '3000.00'],
      [2, '2500.00'],
      [3, '1200.25'],
      [4, '75.00'],
      [5, '50.00'],
    ]);
  });

  it('daily expense calendar on real weekdays with only the month’s days', async () => {
    const cal = (await overview()).calendar;
    // March 2026 starts on a Sunday → column 1 (Saturday-first week).
    expect(cal.weeks[0][0]).toBeNull();
    expect(cal.weeks[0][1]).toMatchObject({ date: '2026-03-01', day: 1, total: '0.00' });
    const cells = cal.weeks.flat().filter(Boolean);
    expect(cells).toHaveLength(31);
    expect(cells.find((c: { day: number }) => c.day === 5)).toMatchObject({ total: '2500.00', count: 1 });
    expect(cells.find((c: { day: number }) => c.day === 20).total).toBe('1200.25');
    expect(cells.every((c: { date: string }) => c.date.startsWith('2026-03'))).toBe(true);
  });

  it('budget alerts: over 100% and at or above 80%', async () => {
    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '2000' }); // 2500 → 125%
    await ctx.patch(`/api/categories/${fuel}`, { monthlyBudget: '1500' }); // 1200.25 → 80.02%
    const { budgetAlerts } = await overview();
    expect(budgetAlerts.overBudget.map((l: { name: string }) => l.name)).toEqual(['أكل']);
    expect(budgetAlerts.nearLimit.map((l: { name: string; usagePercent: string }) => [l.name, l.usagePercent])).toEqual([['بنزين', '80.02']]);
  });
});

describe('position KPIs (current, not monthly)', () => {
  it('KPI 4: total balance of active wallets, and the top wallet', async () => {
    await income('2000', '2026-03-01', bank);
    const inactive = await createWallet(ctx, 'قديمة', '99999.00', '2025-01-01');
    await ctx.patch(`/api/wallets/${inactive}`, { status: 'inactive' });
    const o = await overview();
    // Seeded wallets have 0 balance; inactive wallet excluded.
    expect(o.kpis.totalWalletBalance).toBe('8000.00');
    expect(o.topWallet).toMatchObject({ name: 'حساب', balance: '7000.00' });
    expect(o.wallets.some((w: { name: string }) => w.name === 'قديمة')).toBe(false);
  });

  it('KPI 5–6: outstanding loans (لم تُرد) and debts (لسه عليا)', async () => {
    const loan = await ctx.post('/api/loans', { date: '2026-02-01', borrowerName: 'أحمد', walletId: cash, principal: '500' });
    await ctx.post('/api/loans', { date: '2026-02-01', borrowerName: 'سارة', walletId: bank, principal: '300' });
    await ctx.post(`/api/loans/${loan.body.data.id}/repayments`, { date: '2026-02-05', amount: '500', walletId: cash }); // settled
    await ctx.post('/api/debts', { date: '2026-02-01', lenderName: 'محمد', walletId: cash, principal: '2000' });
    expect((await overview()).kpis).toMatchObject({ outstandingLoans: '300.00', outstandingDebts: '2000.00' });
  });

  it('KPI 7: remaining amount of active associations', async () => {
    await ctx.post('/api/associations', { name: 'أ', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', currentInstallment: 4 });
    await ctx.post('/api/associations', { name: 'ب', installmentAmount: '500', installmentsCount: 4, startDate: '2026-01-01', currentInstallment: 4 }); // completed
    expect((await overview()).kpis.associationRemaining).toBe('6000.00');
  });

  it('financial warning: deficit when expenses exceed income', async () => {
    await income('1000', '2026-03-01');
    await expense('1500.75', '2026-03-02');
    expect((await overview()).savings).toMatchObject({ state: 'deficit', deficit: '500.75' });
  });
});

describe('investments are separate from consumption', () => {
  it('shows gold and certificates without counting them as expenses', async () => {
    // Bought with savings recorded before (no wallet): a wallet purchase must fit the wallet's balance.
    await ctx.post('/api/gold', { date: '2026-03-10', weightGrams: '8', purchasePrice: '28800', goldPricePerGram: '3500' });
    await ctx.put('/api/gold/weight-prices', { weightGrams: '8', salePrice: '30400' });
    await ctx.post('/api/certificates', {
      certificateNumber: 'C1',
      principal: '100000',
      annualRatePercent: '27',
      maturityDate: addMonths(today(), 24),
      durationYears: 3,
    });
    const o = await overview();
    expect(o.investments.gold).toMatchObject({ totalGrams: '8.000', totalInvested: '28800.00', estimatedCurrentValue: '30400.00', totalProfit: '1600.00' });
    expect(o.investments.certificates).toMatchObject({ count: 1, totalPrincipal: '100000.00', totalExpectedReturns: '81000.00', activeCount: 1 });
    expect(o.investments.certificates.nextReturn).toMatchObject({ certificateNumber: 'C1', expectedAmount: '6750.00' });
    expect(o.kpis.monthlyExpenses).toBe('0.00');
  });

  it('validates the period', async () => {
    expect((await ctx.get('/api/dashboard/overview?year=2026&month=13')).status).toBe(400);
    expect((await ctx.get('/api/dashboard/overview')).status).toBe(400);
  });
});
