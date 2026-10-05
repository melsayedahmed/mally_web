import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let wallet: number;
let food: number;
let fuel: number;
let coffee: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'Cash', '100000.00', '2026-01-01');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
  coffee = await idOf(ctx, 'expense_categories', 'قهوة');
});
afterEach(() => ctx.close());

const spend = (categoryId: number, amount: string, date = '2026-09-10') =>
  ctx.post('/api/expenses', { date, amount, walletId: wallet, categoryId });
const setBudget = (categoryId: number, amount: string | null, scope: 'default' | 'month' = 'default') =>
  ctx.put(`/api/budgets/${categoryId}`, { year: 2026, month: 9, scope, amount });
const budget = async (month = 9) => (await ctx.get(`/api/budgets?year=2026&month=${month}`)).body.data;
const line = async (categoryId: number, month = 9) =>
  (await budget(month)).lines.find((l: { categoryId: number }) => l.categoryId === categoryId);

describe('usage and warning status', () => {
  it('50% → normal', async () => {
    await setBudget(food, '1000');
    await spend(food, '500');
    expect(await line(food)).toMatchObject({ budget: '1000.00', actual: '500.00', remaining: '500.00', usagePercent: '50.00', status: 'normal' });
  });

  it('exactly 80% → near limit', async () => {
    await setBudget(food, '1000');
    await spend(food, '800');
    expect(await line(food)).toMatchObject({ usagePercent: '80.00', status: 'near_limit' });
  });

  it('99.99% → near limit', async () => {
    await setBudget(food, '10000');
    await spend(food, '9999');
    expect(await line(food)).toMatchObject({ usagePercent: '99.99', status: 'near_limit' });
  });

  it('exactly 100% → near limit', async () => {
    await setBudget(food, '1000');
    await spend(food, '600');
    await spend(food, '400', '2026-09-30');
    expect(await line(food)).toMatchObject({ usagePercent: '100.00', remaining: '0.00', status: 'near_limit' });
  });

  it('greater than 100% → over budget', async () => {
    await setBudget(food, '1000');
    await spend(food, '1000.01');
    expect(await line(food)).toMatchObject({ remaining: '-0.01', status: 'over_budget' });
  });

  it('budget = 0 → usage is null, no division by zero', async () => {
    await setBudget(food, '0');
    expect(await line(food)).toMatchObject({ budget: '0.00', actual: '0.00', usagePercent: null, status: 'normal' });
    await spend(food, '25');
    expect(await line(food)).toMatchObject({ budget: '0.00', usagePercent: null, remaining: '-25.00', status: 'over_budget' });
  });

  it('actual counts only the selected YEAR/MONTH', async () => {
    await setBudget(food, '1000');
    await spend(food, '100', '2026-08-31');
    await spend(food, '200', '2026-09-01');
    await spend(food, '300', '2026-09-30');
    await spend(food, '400', '2026-10-01');
    expect((await line(food)).actual).toBe('500.00');
  });
});

describe('totals', () => {
  it('total budget, actual, remaining, overall usage and over-budget count', async () => {
    await setBudget(food, '3000');
    await setBudget(fuel, '1000');
    await setBudget(coffee, '200');
    await spend(food, '1500');
    await spend(fuel, '1200.50');
    await spend(coffee, '190');
    await spend(await idOf(ctx, 'expense_categories', 'شرب'), '99.50'); // no budget
    const b = await budget();
    expect(b.totals).toEqual({
      totalBudget: '4200.00',
      totalActual: '2890.50',
      totalRemaining: '1309.50',
      overallUsagePercent: '68.82',
      overallStatus: 'normal',
      budgetedCount: 3,
      overBudgetCount: 1,
      nearLimitCount: 1,
      unbudgetedActual: '99.50',
    });
  });
});

describe('changes apply immediately', () => {
  it('editing an expense', async () => {
    await setBudget(food, '1000');
    const { body } = await spend(food, '500');
    await ctx.patch(`/api/expenses/${body.data.id}`, { amount: '950' });
    expect(await line(food)).toMatchObject({ actual: '950.00', status: 'near_limit' });
    await ctx.patch(`/api/expenses/${body.data.id}`, { categoryId: fuel });
    expect(await line(food)).toMatchObject({ actual: '0.00', status: 'normal' });
    await ctx.patch(`/api/expenses/${body.data.id}`, { categoryId: food, date: '2026-10-05' });
    expect((await line(food)).actual).toBe('0.00');
    expect((await line(food, 10)).actual).toBe('950.00');
  });

  it('deleting an expense', async () => {
    await setBudget(food, '1000');
    await spend(food, '300');
    const big = await spend(food, '900');
    expect((await line(food)).status).toBe('over_budget');
    await ctx.del(`/api/expenses/${big.body.data.id}`);
    expect(await line(food)).toMatchObject({ actual: '300.00', remaining: '700.00', status: 'normal' });
    expect((await budget()).totals.overBudgetCount).toBe(0);
  });

  it('changing the category budget (default and month-only)', async () => {
    await spend(food, '900');
    expect(await line(food)).toMatchObject({ budget: null, status: 'unbudgeted' });

    const r = await setBudget(food, '1000');
    expect(r.status).toBe(200);
    expect(r.body.data.lines.find((l: { categoryId: number }) => l.categoryId === food)).toMatchObject({ budget: '1000.00', budgetSource: 'default', status: 'near_limit' });
    // The default also changes the category itself.
    expect((await ctx.get('/api/categories')).body.data.find((c: { id: number }) => c.id === food).monthlyBudget).toBe('1000.00');

    await setBudget(food, '2000', 'month');
    expect(await line(food)).toMatchObject({ budget: '2000.00', budgetSource: 'month', usagePercent: '45.00', status: 'normal' });
    expect((await line(food, 10)).budget).toBe('1000.00'); // other months keep the default

    await setBudget(food, null, 'month');
    expect(await line(food)).toMatchObject({ budget: '1000.00', budgetSource: 'default' });

    await ctx.patch(`/api/categories/${food}`, { monthlyBudget: '500' });
    expect((await line(food)).status).toBe('over_budget');
    expect((await ctx.get('/api/dashboard?year=2026&month=9')).body.data.budget.lines.find((l: { categoryId: number }) => l.categoryId === food).status).toBe('over_budget');
  });

  it('rejects invalid budgets', async () => {
    for (const amount of ['-1', 'abc', '1.001']) {
      expect((await setBudget(food, amount)).status, amount).toBe(400);
    }
    expect((await ctx.put('/api/budgets/9999', { year: 2026, month: 9, scope: 'default', amount: '1' })).status).toBe(404);
    expect((await ctx.put(`/api/budgets/${food}`, { year: 2026, month: 13, scope: 'month', amount: '1' })).status).toBe(400);
  });
});
