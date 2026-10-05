import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, count, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let wallet: number;
let salary: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'Cash', '0.00', '2025-01-01');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
});
afterEach(() => ctx.close());

const earn = (amount: string, date: string) => ctx.post('/api/income', { date, amount, walletId: wallet, incomeSourceId: salary });
const plan = (year: number, month: number, expectedAmount: string | null) => ctx.put(`/api/income-plans/${year}/${month}`, { expectedAmount });
const yearView = async (year = 2026) => (await ctx.get(`/api/income-plans?year=${year}`)).body.data;
const monthOf = async (month: number, year = 2026) => (await yearView(year)).months[month - 1];

describe('statuses', () => {
  it('لا يوجد خطة when no expected income is set — actual still shown', async () => {
    await earn('5000', '2026-03-15');
    expect(await monthOf(3)).toMatchObject({ expected: null, actual: '5000.00', difference: null, status: 'no_plan' });
  });

  it('مطابق when actual equals expected', async () => {
    await plan(2026, 3, '8500');
    await earn('8000', '2026-03-01');
    await earn('500', '2026-03-31');
    expect(await monthOf(3)).toMatchObject({ expected: '8500.00', actual: '8500.00', difference: '0.00', status: 'matched' });
  });

  it('أعلى من المتوقع when actual is above expected', async () => {
    await plan(2026, 3, '8500');
    await earn('8500.01', '2026-03-01');
    expect(await monthOf(3)).toMatchObject({ difference: '0.01', status: 'above' });
  });

  it('أقل من المتوقع when actual is below expected (including no income at all)', async () => {
    await plan(2026, 3, '8500');
    expect(await monthOf(3)).toMatchObject({ actual: '0.00', difference: '-8500.00', status: 'below' });
    await earn('6375', '2026-03-01');
    expect(await monthOf(3)).toMatchObject({ difference: '-2125.00', achievedPercent: '75.00', status: 'below' });
  });
});

describe('actual always comes from real income', () => {
  it('follows creates, edits and deletes immediately', async () => {
    await plan(2026, 5, '1000');
    const { body } = await earn('1000', '2026-05-10');
    expect((await monthOf(5)).status).toBe('matched');
    await ctx.patch(`/api/income/${body.data.id}`, { amount: '1200' });
    expect(await monthOf(5)).toMatchObject({ actual: '1200.00', status: 'above' });
    await ctx.patch(`/api/income/${body.data.id}`, { date: '2026-06-01' });
    expect(await monthOf(5)).toMatchObject({ actual: '0.00', status: 'below' });
    expect((await monthOf(6)).actual).toBe('1200.00');
    await ctx.del(`/api/income/${body.data.id}`);
    expect((await monthOf(6)).actual).toBe('0.00');
  });

  it('transfers, returned loans and received debts are never counted as actual income', async () => {
    await plan(2026, 4, '1000');
    const other = await createWallet(ctx, 'Bank', '5000.00', '2025-01-01');
    await ctx.post('/api/transfers', { date: '2026-04-02', amount: '1000', fromWalletId: other, toWalletId: wallet });
    await ctx.post('/api/debts', { date: '2026-04-03', lenderName: 'محمد', walletId: wallet, principal: '1000' });
    expect(await monthOf(4)).toMatchObject({ actual: '0.00', status: 'below' });
  });
});

describe('year transitions', () => {
  it('attributes Dec 31 and Jan 1 to their own years and months', async () => {
    await plan(2025, 12, '1000');
    await plan(2026, 1, '2000');
    await earn('1000', '2025-12-31');
    await earn('2000', '2026-01-01');

    const y2025 = await yearView(2025);
    expect(y2025.months[11]).toMatchObject({ expected: '1000.00', actual: '1000.00', status: 'matched' });
    expect(y2025.months[0]).toMatchObject({ actual: '0.00', status: 'no_plan' });
    expect(y2025.totals).toMatchObject({ expectedTotal: '1000.00', actualTotal: '1000.00', difference: '0.00', status: 'matched' });

    const y2026 = await yearView(2026);
    expect(y2026.months[0]).toMatchObject({ expected: '2000.00', actual: '2000.00', status: 'matched' });
    expect(y2026.months[11]).toMatchObject({ expected: null, actual: '0.00' });
    expect(y2026.totals).toMatchObject({ expectedTotal: '2000.00', actualTotal: '2000.00', status: 'matched' });
  });

  it('plans for the same month in different years are independent', async () => {
    await plan(2025, 6, '100');
    await plan(2026, 6, '200');
    expect((await monthOf(6, 2025)).expected).toBe('100.00');
    expect((await monthOf(6, 2026)).expected).toBe('200.00');
    await plan(2026, 6, null);
    expect((await monthOf(6, 2025)).expected).toBe('100.00');
    expect((await monthOf(6, 2026)).status).toBe('no_plan');
  });
});

describe('annual totals and editing plans', () => {
  it('sums expected (planned months) and actual (all months)', async () => {
    await ctx.put('/api/income-plans/2026', {
      months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, expectedAmount: '10000' })),
    });
    await earn('10000', '2026-01-15');
    await earn('12000', '2026-02-15');
    await earn('9000.50', '2026-03-15');
    const y = await yearView();
    expect(y.totals).toMatchObject({
      expectedTotal: '120000.00',
      actualTotal: '31000.50',
      difference: '-88999.50',
      status: 'below',
      plannedMonths: 12,
    });
    expect(await count(ctx, 'monthly_income_plans')).toBe(12);
  });

  it('updates and removes a month plan, and bulk updates are all-or-nothing', async () => {
    await plan(2026, 7, '5000');
    const r = await plan(2026, 7, '6000');
    expect(r.body.data.months[6].expected).toBe('6000.00');
    expect(await count(ctx, 'monthly_income_plans')).toBe(1);
    await plan(2026, 7, null);
    expect(await count(ctx, 'monthly_income_plans')).toBe(0);

    const bad = await ctx.put('/api/income-plans/2026', { months: [{ month: 1, expectedAmount: '1' }, { month: 2, expectedAmount: '-5' }] });
    expect(bad.status).toBe(400);
    expect(await count(ctx, 'monthly_income_plans')).toBe(0);
  });

  it('validates input', async () => {
    expect((await plan(2026, 13, '1')).status).toBe(400);
    expect((await plan(1999, 1, '1')).status).toBe(400);
    expect((await plan(2026, 1, '-1')).status).toBe(400);
    expect((await ctx.get('/api/income-plans')).status).toBe(400);
  });

  it('the Income page compares the month with this plan', async () => {
    await plan(2026, 9, '8000');
    await earn('6000', '2026-09-01');
    const s = (await ctx.get('/api/income/summary?year=2026&month=9')).body.data;
    expect(s.plan).toEqual({ planned: '8000.00', actual: '6000.00', difference: '-2000.00', achievedPercent: '75.00' });
  });
});
