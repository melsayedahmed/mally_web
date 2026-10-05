/**
 * Current Month / Live Transactions — the page reads income and expenses through
 * the list endpoints with year+month, so every filter runs in the database.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;
let salary: number;
let freelance: number;
let food: number;
let fuel: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'خزنة', '100000.00', '2025-01-01');
  bank = await createWallet(ctx, 'حساب', '0.00', '2025-01-01');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  freelance = await idOf(ctx, 'income_sources', 'فريلانس');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  fuel = await idOf(ctx, 'expense_categories', 'بنزين');
});
afterEach(() => ctx.close());

const income = (amount: string, date: string, walletId = cash, incomeSourceId = salary, notes?: string) =>
  ctx.post('/api/income', { date, amount, walletId, incomeSourceId, notes });
const expense = (amount: string, date: string, categoryId = food, walletId = cash, notes?: string) =>
  ctx.post('/api/expenses', { date, amount, walletId, categoryId, notes });
const incomes = async (qs: string) => (await ctx.get(`/api/income?${qs}`)).body.data;
const expenses = async (qs: string) => (await ctx.get(`/api/expenses?${qs}`)).body.data;
const amounts = (page: { items: { amount: string }[] }) => page.items.map((i) => i.amount);

describe('month and year switching', () => {
  beforeEach(async () => {
    await income('8000', '2026-09-01', cash, salary, 'مرتب سبتمبر');
    await income('1500', '2026-09-30', bank, freelance, 'موقع');
    await income('9000', '2026-10-01');
    await income('7000', '2025-09-15');
    await expense('250', '2026-09-01', food, cash, 'غدا');
    await expense('400', '2026-09-30', fuel, bank);
    await expense('100', '2026-08-31');
    await expense('60', '2025-09-10');
  });

  it('shows only the selected month’s rows with full details', async () => {
    const inc = await incomes('year=2026&month=9');
    expect(inc).toMatchObject({ total: 2, totalAmount: '9500.00' });
    expect(inc.items[0]).toMatchObject({ date: '2026-09-30', amount: '1500.00', walletName: 'حساب', incomeSourceName: 'فريلانس', notes: 'موقع' });
    const exp = await expenses('year=2026&month=9');
    expect(exp).toMatchObject({ total: 2, totalAmount: '650.00' });
    expect(exp.items[1]).toMatchObject({ date: '2026-09-01', amount: '250.00', walletName: 'خزنة', categoryName: 'أكل', notes: 'غدا' });
  });

  it('switching the month changes the rows', async () => {
    expect(amounts(await incomes('year=2026&month=10'))).toEqual(['9000.00']);
    expect(amounts(await expenses('year=2026&month=8'))).toEqual(['100.00']);
  });

  it('switching the year keeps the month but changes the rows', async () => {
    expect(amounts(await incomes('year=2025&month=9'))).toEqual(['7000.00']);
    expect(amounts(await expenses('year=2025&month=9'))).toEqual(['60.00']);
  });

  it('empty months return no rows and zero totals', async () => {
    for (const page of [await incomes('year=2026&month=2'), await expenses('year=2024&month=12')]) {
      expect(page).toMatchObject({ items: [], total: 0, totalAmount: '0.00' });
    }
  });

  it('search stays within the selected month', async () => {
    expect(amounts(await incomes('year=2026&month=9&search=موقع'))).toEqual(['1500.00']);
    expect((await incomes('year=2026&month=10&search=موقع')).total).toBe(0);
    expect(amounts(await expenses('year=2026&month=9&search=بنزين'))).toEqual(['400.00']);
    expect(amounts(await expenses('year=2026&month=9&search=خزنة'))).toEqual(['250.00']);
  });

  it('sorting', async () => {
    expect(amounts(await incomes('year=2026&month=9&sortBy=amount&sortDir=asc'))).toEqual(['1500.00', '8000.00']);
    expect(amounts(await expenses('year=2026&month=9&sortBy=date&sortDir=asc'))).toEqual(['250.00', '400.00']);
    expect((await expenses('year=2026&month=9&sortBy=category&sortDir=asc')).items[0].categoryName).toBe('أكل');
  });
});

describe('large transaction volume', () => {
  const N = 3000;
  beforeEach(async () => {
    // amount = (i mod 100) + 1, spread over 60 days starting 2026-09-01 → Sept and Oct.
    await ctx.db.query(
      `INSERT INTO expense_transactions (date, amount, wallet_id, category_id, notes)
       SELECT DATE '2026-09-01' + (i % 61), (i % 100) + 1, $1, $2, 'رقم ' || i
       FROM generate_series(1, ${N}) AS i`,
      [cash, food],
    );
  });

  it('totals are exact for the whole month, not just the page', async () => {
    const { rows } = await ctx.db.query<{ n: number; s: string }>(
      `SELECT count(*)::int AS n, sum(amount)::text AS s FROM expense_transactions WHERE date BETWEEN '2026-09-01' AND '2026-09-30'`,
    );
    const page = await expenses('year=2026&month=9&pageSize=50');
    expect(page.items).toHaveLength(50);
    expect(page.total).toBe(rows[0]!.n);
    expect(page.totalAmount).toBe(rows[0]!.s);
    expect(page.items.every((i: { date: string }) => i.date.startsWith('2026-09'))).toBe(true);
  });

  it('pagination walks every row of the month exactly once', async () => {
    const first = await expenses('year=2026&month=10&pageSize=100&sortBy=amount&sortDir=desc');
    const pages = Math.ceil(first.total / 100);
    const seen = new Set<number>();
    for (let p = 1; p <= pages; p++) {
      const page = await expenses(`year=2026&month=10&pageSize=100&page=${p}&sortBy=amount&sortDir=desc`);
      for (const item of page.items) seen.add(item.id);
    }
    expect(seen.size).toBe(first.total);
    expect((await expenses(`year=2026&month=10&pageSize=100&page=${pages + 1}`)).items).toEqual([]);
  });

  it('search and sort run in the database across all pages', async () => {
    const hit = await expenses('year=2026&month=9&search=رقم 2999');
    expect(hit.total).toBe(1);
    expect(hit.items[0].notes).toBe('رقم 2999');
    const top = await expenses('year=2026&month=9&sortBy=amount&sortDir=desc&pageSize=1');
    expect(top.items[0].amount).toBe('100.00');
  });
});
