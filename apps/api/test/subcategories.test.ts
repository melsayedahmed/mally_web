/**
 * «التصنيفات الفرعية»: an optional level under an expense category. Created, renamed (no two alike in a category),
 * given a budget and deleted under the account's own categories; an expense may carry one of ITS category only
 * (changing the category drops it); the list names it and filters by it; deleting it keeps the expenses in their
 * category; budgets and the monthly summary show each subcategory inside its category without counting anything
 * twice; the export adds the column only when used; another account can neither see nor use them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
let wallet: number;
let food: number;
let other: number;
beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'Cash', '100000.00', '2026-01-01');
  const cats = (await ctx.get('/api/categories')).body.data as { id: number; name: string }[];
  food = cats.find((c) => c.name === 'أكل')!.id;
  other = cats.find((c) => c.name === 'بنزين')!.id;
});
afterEach(() => ctx.close());

type Cat = { id: number; name: string; subcategories: { id: number; name: string; monthlyBudget: string | null; usageCount: number }[] };
const category = async (id: number): Promise<Cat> => ((await ctx.get('/api/categories')).body.data as Cat[]).find((c) => c.id === id)!;
const subId = async (catId: number, name: string) => (await category(catId)).subcategories.find((s) => s.name === name)!.id;
const expense = (body: object) => ctx.post('/api/expenses', { date: '2026-09-05', amount: '100', walletId: wallet, categoryId: food, ...body });

describe('subcategories', () => {
  it('a new account starts with the suggested ones; add, rename, budget, refuse a duplicate, delete', async () => {
    expect((await category(food)).subcategories.map((s) => s.name)).toEqual(['فطار', 'غدا', 'عشا', 'أكل برة', 'حلويات']);
    expect((await category(other)).subcategories).toEqual([]);

    const added = await ctx.post(`/api/categories/${other}/subcategories`, { name: 'بنزين 92', monthlyBudget: '500' });
    expect(added.status).toBe(201);
    expect(added.body.data.subcategories).toMatchObject([{ name: 'بنزين 92', monthlyBudget: '500.00', usageCount: 0 }]);
    const id = added.body.data.subcategories[0].id;
    expect((await ctx.post(`/api/categories/${other}/subcategories`, { name: ' بنزين  92 ' })).status).toBe(409);
    // The same name under another category is fine.
    expect((await ctx.post(`/api/categories/${food}/subcategories`, { name: 'بنزين 92' })).status).toBe(201);

    const renamed = await ctx.patch(`/api/subcategories/${id}`, { name: 'بنزين 95', monthlyBudget: null });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.subcategories).toMatchObject([{ id, name: 'بنزين 95', monthlyBudget: null }]);
    expect((await ctx.patch(`/api/subcategories/${await subId(food, 'غدا')}`, { name: 'عشا' })).status).toBe(409);

    const deleted = await ctx.del(`/api/subcategories/${id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data.subcategories).toEqual([]);
    expect((await ctx.patch(`/api/subcategories/${id}`, { name: 'x' })).status).toBe(404);
  });

  it('an expense carries a subcategory of its own category only; changing the category drops it; deleting it keeps the expense', async () => {
    const lunch = await subId(food, 'غدا');
    const created = await expense({ subcategoryId: lunch, description: 'كشري' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ categoryId: food, subcategoryId: lunch, subcategoryName: 'غدا' });
    // Another category's subcategory is refused, and nothing is recorded.
    const before = (await ctx.get('/api/expenses?year=2026&month=9')).body.data.total;
    expect((await expense({ categoryId: other, subcategoryId: lunch })).status).toBeGreaterThanOrEqual(400);
    expect((await ctx.get('/api/expenses?year=2026&month=9')).body.data.total).toBe(before);

    const id = created.body.data.id;
    const dinner = await subId(food, 'عشا');
    expect((await ctx.patch(`/api/expenses/${id}`, { subcategoryId: dinner })).body.data).toMatchObject({ subcategoryId: dinner, subcategoryName: 'عشا' });
    expect((await ctx.patch(`/api/expenses/${id}`, { subcategoryId: null })).body.data).toMatchObject({ subcategoryId: null, subcategoryName: null });
    await ctx.patch(`/api/expenses/${id}`, { subcategoryId: dinner });
    // A new category without a subcategory: the old one is dropped.
    expect((await ctx.patch(`/api/expenses/${id}`, { categoryId: other })).body.data).toMatchObject({ categoryId: other, subcategoryId: null });
    // Back to the food category with one of its subcategories; a food subcategory with another category is refused.
    expect((await ctx.patch(`/api/expenses/${id}`, { categoryId: food, subcategoryId: dinner })).body.data).toMatchObject({ categoryId: food, subcategoryId: dinner });
    expect((await ctx.patch(`/api/expenses/${id}`, { categoryId: other, subcategoryId: dinner })).status).toBeGreaterThanOrEqual(400);

    expect((await category(food)).subcategories.find((s) => s.id === dinner)!.usageCount).toBe(1);
    await ctx.del(`/api/subcategories/${dinner}`);
    const kept = (await ctx.get(`/api/expenses/${id}`)).body.data;
    expect(kept).toMatchObject({ categoryId: food, subcategoryId: null, amount: '100.00' });
  });

  it('the list names and filters by subcategory; search finds its name', async () => {
    const lunch = await subId(food, 'غدا');
    await expense({ subcategoryId: lunch, amount: '40' });
    await expense({ subcategoryId: await subId(food, 'حلويات'), amount: '25' });
    await expense({ amount: '10' });
    const filtered = (await ctx.get(`/api/expenses?year=2026&month=9&subcategoryId=${lunch}`)).body.data;
    expect(filtered.items.map((e: { amount: string }) => e.amount)).toEqual(['40.00']);
    expect(filtered.items[0].subcategoryName).toBe('غدا');
    const found = (await ctx.get('/api/expenses?year=2026&month=9&search=حلويات')).body.data;
    expect(found.items.map((e: { amount: string }) => e.amount)).toEqual(['25.00']);
  });

  it('budget: each subcategory with its own budget inside the category; the totals count nothing twice', async () => {
    const sweets = await subId(food, 'حلويات');
    await ctx.patch(`/api/subcategories/${sweets}`, { monthlyBudget: '300' });
    await ctx.put(`/api/budgets/${food}`, { year: 2026, month: 9, scope: 'month', amount: '1000' });
    await expense({ subcategoryId: sweets, amount: '320' });
    await expense({ subcategoryId: await subId(food, 'غدا'), amount: '100' });
    await expense({ amount: '80' });
    const b = (await ctx.get('/api/budgets?year=2026&month=9')).body.data;
    const line = b.lines.find((l: { categoryId: number }) => l.categoryId === food);
    expect(line).toMatchObject({ actual: '500.00', budget: '1000.00', status: 'normal' });
    expect(line.subcategories).toEqual([
      expect.objectContaining({ name: 'غدا', actual: '100.00', budget: null, status: 'unbudgeted', count: 1 }),
      expect.objectContaining({ name: 'حلويات', actual: '320.00', budget: '300.00', status: 'over_budget', remaining: '-20.00', count: 1 }),
    ]);
    expect(JSON.stringify(b.totals)).not.toContain('920');
  });

  it('the monthly summary splits each category by subcategory (shares of the category); the export adds the column when used', async () => {
    await expense({ subcategoryId: await subId(food, 'غدا'), amount: '75' });
    await expense({ amount: '25' });
    const s = (await ctx.get('/api/expenses/summary?year=2026&month=9')).body.data;
    const line = s.byCategory.find((c: { id: number }) => c.id === food);
    expect(line).toMatchObject({ amount: '100.00' });
    expect(line.subcategories).toEqual([{ id: expect.any(Number), name: 'غدا', amount: '75.00', count: 1, sharePercent: '75.00' }]);

    const csv = await ctx.inject({ method: 'GET', url: '/api/exports?format=csv&scope=expenses&range=all' });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('التصنيف الفرعي');
    expect(csv.body).toContain('غدا');
  });

  it('another account can neither see nor use them', async () => {
    const lunch = await subId(food, 'غدا');
    const b = await ctx.registerUser('sub-other@example.com', testPhone());
    const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
      ctx.request(method, url, payload, b.cookie);
    expect((await call('PATCH', `/api/subcategories/${lunch}`, { name: 'x' })).status).toBe(404);
    expect((await call('DELETE', `/api/subcategories/${lunch}`)).status).toBe(404);
    expect((await call('POST', `/api/categories/${food}/subcategories`, { name: 'x' })).status).toBe(404);
    const theirFood = ((await call('GET', '/api/categories')).body.data as Cat[]).find((c) => c.name === 'أكل')!;
    expect(theirFood.subcategories.some((s) => s.id === lunch)).toBe(false);
    const theirWallet = (await call('POST', '/api/wallets', { name: 'w', type: 'cash', openingBalance: '100', openingDate: '2026-01-01' })).body.data.id;
    const res = await call('POST', '/api/expenses', { date: '2026-09-05', amount: '5', walletId: theirWallet, categoryId: theirFood.id, subcategoryId: lunch });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
