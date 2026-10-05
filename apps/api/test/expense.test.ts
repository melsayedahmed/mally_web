import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let fuel: number;
let food: number;
let coffee: number;
let main: number;
let bank: number;

beforeEach(async () => {
  ctx = await createTestContext();
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  coffee = await idOf(ctx, 'expense_categories', 'قهوة');
  main = await createWallet(ctx, 'خزنة', '10000.00', '2025-01-01');
  bank = await createWallet(ctx, 'حساب', '5000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const add = (amount: string, date = '2026-09-10', categoryId = food, walletId = main, notes?: string) =>
  ctx.post('/api/expenses', { date, amount, categoryId, walletId, notes });
const summary = async (year = 2026, month = 9) => (await ctx.get(`/api/expenses/summary?year=${year}&month=${month}`)).body.data;
const list = async (qs: string) => (await ctx.get(`/api/expenses?${qs}`)).body.data;

describe('creating expenses', () => {
  it('decreases the wallet balance and counts as spending', async () => {
    const res = await add('245.75', '2026-09-10', fuel, main, 'تفويل');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amount: '245.75', categoryName: 'بنزين', walletName: 'خزنة', notes: 'تفويل', linkedTo: null });
    expect(await balanceOf(ctx, main)).toBe('9754.25');
    const d = (await ctx.get('/api/dashboard?year=2026&month=9')).body.data;
    expect(d.cashflow.totalExpenses).toBe('245.75');
  });

  it('requires date, amount, category and wallet', async () => {
    const res = await ctx.post('/api/expenses', {});
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['amount', 'categoryId', 'date', 'walletId']);
  });

  it('rejects invalid amounts', async () => {
    for (const amount of ['0', '-1', '-0.01', 'abc', '1.999']) {
      expect((await add(amount)).status, amount).toBe(400);
    }
    expect(await count(ctx, 'expense_transactions')).toBe(0);
  });

  it('rejects invalid references', async () => {
    expect((await add('10', '2026-09-10', 9999)).body.error.rule).toBe('INVALID_REFERENCE');
    expect((await add('10', '2026-09-10', food, 9999)).body.error.rule).toBe('INVALID_REFERENCE');
    await ctx.patch(`/api/categories/${coffee}`, { status: 'archived' });
    expect((await add('10', '2026-09-10', coffee)).body.error.rule).toBe('ARCHIVED_REFERENCE');
    await ctx.patch(`/api/wallets/${bank}`, { status: 'inactive' });
    expect((await add('10', '2026-09-10', food, bank)).body.error.rule).toBe('INACTIVE_REFERENCE');
    expect(await count(ctx, 'expense_transactions')).toBe(0);
  });
});

describe('totals', () => {
  beforeEach(async () => {
    await add('99.99', '2026-08-31', food);
    await add('120.50', '2026-09-01', food);
    await add('79.50', '2026-09-01', fuel, bank);
    await add('35.00', '2026-09-15', coffee);
    await add('15.00', '2026-09-30', coffee);
    await add('500.00', '2026-10-01', fuel);
    await add('1.01', '2025-09-01', food);
  });

  it('monthly expenses = SUM(expenses where YEAR = year AND MONTH = month)', async () => {
    const s = await summary();
    expect(s).toMatchObject({ total: '250.00', count: 4 });
    expect((await summary(2026, 8)).total).toBe('99.99');
    expect((await summary(2026, 10)).total).toBe('500.00');
  });

  it('annual expenses cover the whole selected year', async () => {
    expect((await summary()).annualTotal).toBe('849.99');
    expect((await summary(2025, 9)).annualTotal).toBe('1.01');
  });

  it('category actual spending for the selected month', async () => {
    const s = await summary();
    expect(s.byCategory.map((c: { name: string; amount: string; count: number; sharePercent: string }) => [c.name, c.amount, c.count, c.sharePercent])).toEqual([
      ['أكل', '120.50', 1, '48.20'],
      ['بنزين', '79.50', 1, '31.80'],
      ['قهوة', '50.00', 2, '20.00'],
    ]);
    expect(s.byWallet.map((w: { name: string; amount: string }) => [w.name, w.amount])).toEqual([
      ['خزنة', '170.50'],
      ['حساب', '79.50'],
    ]);
  });

  it('daily expense = SUM(expenses on that date) for every day of the month', async () => {
    const s = await summary();
    expect(s.daily).toHaveLength(30);
    expect(s.daily[0]).toEqual({ date: '2026-09-01', total: '200.00', count: 2 });
    expect(s.daily[14]).toEqual({ date: '2026-09-15', total: '35.00', count: 1 });
    expect(s.daily[29]).toEqual({ date: '2026-09-30', total: '15.00', count: 1 });
    expect(s.daily.filter((d: { count: number }) => d.count === 0)).toHaveLength(27);
    expect(s.dailyAverage).toBe('8.33');
  });

  it('category spending drives budget usage', async () => {
    await ctx.patch(`/api/categories/${coffee}`, { monthlyBudget: '60' });
    let s = await summary();
    expect(s.byCategory.find((c: { id: number }) => c.id === coffee).budget).toMatchObject({
      budget: '60.00',
      actual: '50.00',
      remaining: '10.00',
      status: 'near_limit',
    });
    expect(s.budget).toMatchObject({ totalBudget: '60.00', totalActual: '50.00' });
    await add('20', '2026-09-20', coffee);
    s = await summary();
    expect(s.byCategory.find((c: { id: number }) => c.id === coffee).budget.status).toBe('over_budget');
    // A budgeted category without spending still appears.
    await ctx.patch(`/api/categories/${fuel}`, { monthlyBudget: '1000' });
    expect((await summary(2026, 8)).byCategory.find((c: { id: number }) => c.id === fuel).budget.actual).toBe('0.00');
  });
});

describe('top five expenses', () => {
  it('returns the five largest individual expenses of the month, ranked', async () => {
    await add('50', '2026-09-01', food);
    await add('900', '2026-09-02', fuel);
    await add('300', '2026-09-03', coffee);
    await add('300', '2026-09-20', food); // ties with 300 above → more recent first
    await add('1200', '2026-09-05', food);
    await add('75', '2026-09-06', coffee);
    await add('5000', '2026-10-01', fuel); // other month — excluded
    const { top } = await summary();
    expect(top.map((t: { rank: number; categoryName: string; date: string; amount: string }) => [t.rank, t.categoryName, t.date, t.amount])).toEqual([
      [1, 'أكل', '2026-09-05', '1200.00'],
      [2, 'بنزين', '2026-09-02', '900.00'],
      [3, 'أكل', '2026-09-20', '300.00'],
      [4, 'قهوة', '2026-09-03', '300.00'],
      [5, 'قهوة', '2026-09-06', '75.00'],
    ]);
  });

  it('returns fewer than five when the month has fewer expenses', async () => {
    await add('10', '2026-09-01');
    expect((await summary()).top).toHaveLength(1);
    expect((await summary(2026, 1)).top).toEqual([]);
  });
});

describe('editing expenses', () => {
  it('moves money and spending between wallets, categories and months', async () => {
    const { body } = await add('400', '2026-09-10', food, main);
    const res = await ctx.patch(`/api/expenses/${body.data.id}`, { amount: '450.25', categoryId: fuel, walletId: bank, date: '2026-08-31' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ amount: '450.25', categoryName: 'بنزين', walletName: 'حساب', date: '2026-08-31' });
    expect(await balanceOf(ctx, main)).toBe('10000.00');
    expect(await balanceOf(ctx, bank)).toBe('4549.75');
    expect((await summary(2026, 9)).total).toBe('0.00');
    expect((await summary(2026, 8)).byCategory[0]).toMatchObject({ name: 'بنزين', amount: '450.25' });
  });

  it('validates edits', async () => {
    const { body } = await add('400');
    const url = `/api/expenses/${body.data.id}`;
    expect((await ctx.patch(url, { amount: '0' })).status).toBe(400);
    expect((await ctx.patch(url, { categoryId: 9999 })).body.error.rule).toBe('INVALID_REFERENCE');
    await ctx.patch(`/api/categories/${coffee}`, { status: 'inactive' });
    expect((await ctx.patch(url, { categoryId: coffee })).body.error.rule).toBe('INACTIVE_REFERENCE');
    expect((await ctx.patch('/api/expenses/9999', { amount: '1' })).status).toBe(404);
  });

  it('can still correct an expense whose category was archived later', async () => {
    const { body } = await add('400', '2026-09-10', coffee);
    await ctx.patch(`/api/categories/${coffee}`, { status: 'archived' });
    const res = await ctx.patch(`/api/expenses/${body.data.id}`, { amount: '350', notes: 'تصحيح' });
    expect(res.body.data).toMatchObject({ amount: '350.00', categoryName: 'قهوة', notes: 'تصحيح' });
  });
});

describe('deleting expenses', () => {
  it('restores the wallet and removes the spending everywhere', async () => {
    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '1000' });
    const a = await add('600', '2026-09-10', food);
    await add('100', '2026-09-11', food);
    expect((await ctx.del(`/api/expenses/${a.body.data.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, main)).toBe('9900.00');
    const s = await summary();
    expect(s.total).toBe('100.00');
    expect(s.top).toHaveLength(1);
    expect(s.byCategory[0].budget).toMatchObject({ actual: '100.00', remaining: '900.00', status: 'normal' });
    const dash = (await ctx.get('/api/dashboard?year=2026&month=9')).body.data;
    expect(dash.cashflow.totalExpenses).toBe('100.00');
  });

  it('locks expenses created by association installments', async () => {
    const assoc = await ctx.post('/api/associations', {
      name: 'جمعية',
      installmentsCount: 2,
      installmentAmount: '1000',
      startDate: '2026-09-01',
    });
    const pay = await ctx.post(`/api/associations/${assoc.body.data.id}/payments`, { date: '2026-09-01', walletId: main });
    const expenseId = pay.body.data.payments[0].expenseTransactionId;
    expect((await ctx.get(`/api/expenses/${expenseId}`)).body.data).toMatchObject({ linkedTo: 'association', categoryName: 'جمعيات' });
    expect((await ctx.patch(`/api/expenses/${expenseId}`, { amount: '1' })).body.error.rule).toBe('LINKED_RECORD');
    expect((await ctx.del(`/api/expenses/${expenseId}`)).body.error.rule).toBe('LINKED_RECORD');
    expect(await count(ctx, 'expense_transactions')).toBe(1);
  });
});

describe('listing and filters', () => {
  beforeEach(async () => {
    await add('10', '2026-08-31', food, main, 'فطار');
    await add('20', '2026-09-01', fuel, main, 'بنزينة الطريق');
    await add('30', '2026-09-15', coffee, bank, 'كافيه');
    await add('40', '2026-09-30', food, bank, 'غدا');
    await add('50', '2026-10-01', fuel, main);
  });
  const amounts = (page: { items: { amount: string }[] }) => page.items.map((i) => i.amount);

  it('filters by month/year, year and date range', async () => {
    expect(await list('year=2026&month=9')).toMatchObject({ total: 3, totalAmount: '90.00' });
    expect((await list('year=2026')).total).toBe(5);
    expect(amounts(await list('from=2026-09-15&to=2026-10-01&sortDir=asc'))).toEqual(['30.00', '40.00', '50.00']);
  });

  it('filters by category and wallet', async () => {
    expect(amounts(await list(`categoryId=${food}`))).toEqual(['40.00', '10.00']);
    expect(amounts(await list(`walletId=${bank}`))).toEqual(['40.00', '30.00']);
    expect((await list(`categoryId=${fuel}&walletId=${main}&year=2026&month=9`)).totalAmount).toBe('20.00');
  });

  it('searches and sorts', async () => {
    expect(amounts(await list('search=كافيه'))).toEqual(['30.00']);
    expect((await list('search=بنزين')).total).toBe(2); // category name and notes
    expect(amounts(await list('sortBy=amount&sortDir=desc&pageSize=2'))).toEqual(['50.00', '40.00']);
    expect((await list('sortBy=category&sortDir=asc')).items[0].categoryName).toBe('أكل');
  });
});
