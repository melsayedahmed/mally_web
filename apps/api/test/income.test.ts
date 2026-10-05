import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let salary: number;
let freelance: number;
let family: number;
let fawry: number;
let cash: number;

beforeEach(async () => {
  ctx = await createTestContext();
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  freelance = await idOf(ctx, 'income_sources', 'فريلانس');
  family = await idOf(ctx, 'income_sources', 'من الأهل');
  fawry = await createWallet(ctx, 'فوري - اختبار', '0.00', '2025-01-01');
  cash = await createWallet(ctx, 'خزنة', '1000.00', '2025-01-01');
});
afterEach(() => ctx.close());

const add = (amount: string, date = '2026-09-01', walletId = fawry, incomeSourceId = salary, notes?: string) =>
  ctx.post('/api/income', { date, amount, walletId, incomeSourceId, notes });
const summary = async (year = 2026, month = 9) => (await ctx.get(`/api/income/summary?year=${year}&month=${month}`)).body.data;
const list = async (qs: string) => (await ctx.get(`/api/income?${qs}`)).body.data;

describe('creating income', () => {
  it('records the example income and increases the wallet balance', async () => {
    const res = await add('8500', '2026-09-01', fawry, salary, 'قبض اليوم');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      date: '2026-09-01',
      amount: '8500.00',
      walletId: fawry,
      walletName: 'فوري - اختبار',
      incomeSourceId: salary,
      incomeSourceName: 'مرتب',
      notes: 'قبض اليوم',
      linkedTo: null,
    });
    expect(await balanceOf(ctx, fawry)).toBe('8500.00');
  });

  it('feeds monthly income, the dashboard and the savings rate', async () => {
    await add('8500');
    await ctx.post('/api/expenses', { date: '2026-09-02', amount: '2125', walletId: fawry, categoryId: await idOf(ctx, 'expense_categories', 'أكل') });
    const d = (await ctx.get('/api/dashboard?year=2026&month=9')).body.data;
    expect(d.cashflow).toMatchObject({ totalIncome: '8500.00', totalExpenses: '2125.00', net: '6375.00', savingsRatePercent: '75.00' });
    expect((await ctx.get('/api/reports/annual?year=2026')).body.data.months[8].totalIncome).toBe('8500.00');
  });

  it('requires date, amount, wallet and source', async () => {
    const res = await ctx.post('/api/income', { notes: 'x' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['amount', 'date', 'incomeSourceId', 'walletId']);
  });

  it('rejects zero and negative amounts', async () => {
    for (const amount of ['0', '0.00', '-1', '-8500']) {
      const res = await add(amount);
      expect(res.status, amount).toBe(400);
      expect(res.body.error.fields.amount).toBeDefined();
    }
    expect(await count(ctx, 'income_transactions')).toBe(0);
  });

  it('rejects unknown and inactive wallets or sources', async () => {
    expect((await add('10', '2026-09-01', 9999)).body.error.rule).toBe('INVALID_REFERENCE');
    expect((await add('10', '2026-09-01', fawry, 9999)).body.error.rule).toBe('INVALID_REFERENCE');
    await ctx.patch(`/api/income-sources/${family}`, { status: 'inactive' });
    expect((await add('10', '2026-09-01', fawry, family)).body.error.rule).toBe('INACTIVE_REFERENCE');
  });
});

describe('monthly, annual and daily totals', () => {
  beforeEach(async () => {
    await add('100.10', '2026-08-31');
    await add('200.20', '2026-09-01');
    await add('300.30', '2026-09-01', cash, freelance);
    await add('0.40', '2026-09-30', cash, family);
    await add('999.00', '2026-10-01');
    await add('50.00', '2025-09-15');
  });

  it('monthly income = SUM(income where YEAR = year AND MONTH = month)', async () => {
    const s = await summary();
    expect(s.total).toBe('500.90');
    expect(s.count).toBe(3);
    expect((await summary(2026, 8)).total).toBe('100.10');
    expect((await summary(2026, 10)).total).toBe('999.00');
    expect((await summary(2025, 9)).total).toBe('50.00');
  });

  it('annual income covers the whole selected year only', async () => {
    expect((await summary()).annualTotal).toBe('1600.00'); // 100.10 + 200.20 + 300.30 + 0.40 + 999.00
    expect((await summary(2025, 1)).annualTotal).toBe('50.00');
  });

  it('daily income = SUM(income on that date), with every day of the month present', async () => {
    const s = await summary();
    expect(s.daily).toHaveLength(30);
    expect(s.daily[0]).toEqual({ date: '2026-09-01', total: '500.50', count: 2 });
    expect(s.daily[1]).toEqual({ date: '2026-09-02', total: '0.00', count: 0 });
    expect(s.daily[29]).toEqual({ date: '2026-09-30', total: '0.40', count: 1 });
    expect(s.peakDay.date).toBe('2026-09-01');
    expect(s.dailyAverage).toBe('16.70'); // 500.90 / 30 = 16.6966… -> 16.70
  });
});

describe('source and wallet breakdown', () => {
  it('groups income by source with shares (multiple sources)', async () => {
    await add('6000', '2026-09-01', fawry, salary);
    await add('1500', '2026-09-05', fawry, freelance);
    await add('500', '2026-09-10', cash, freelance);
    await add('2000', '2026-09-12', cash, family);
    const s = await summary();
    expect(s.total).toBe('10000.00');
    expect(s.bySource.map((l: { name: string; amount: string; count: number; sharePercent: string }) => [l.name, l.amount, l.count, l.sharePercent])).toEqual([
      ['مرتب', '6000.00', 1, '60.00'],
      ['فريلانس', '2000.00', 2, '20.00'],
      ['من الأهل', '2000.00', 1, '20.00'],
    ]);
  });

  it('groups income by wallet (multiple wallets) and updates each balance', async () => {
    await add('700.25', '2026-09-01', fawry);
    await add('299.75', '2026-09-02', cash);
    await add('1000.00', '2026-09-03', cash, freelance);
    const s = await summary();
    expect(s.byWallet.map((w: { name: string; amount: string }) => [w.name, w.amount])).toEqual([
      ['خزنة', '1299.75'],
      ['فوري - اختبار', '700.25'],
    ]);
    expect(await balanceOf(ctx, fawry)).toBe('700.25');
    expect(await balanceOf(ctx, cash)).toBe('2299.75');
  });

  it('compares actual income with the plan (expected monthly amount, or a month plan)', async () => {
    await ctx.patch(`/api/income-sources/${salary}`, { expectedMonthlyAmount: '8000' });
    await add('6000', '2026-09-01');
    let s = await summary();
    expect(s.bySource[0].plan).toEqual({ planned: '8000.00', actual: '6000.00', difference: '-2000.00', achievedPercent: '75.00' });
    // The overall plan comes from Income Planning (the month's expected income), not from sources.
    expect(s.plan).toBeNull();
    await ctx.put('/api/income-plans/2026/9', { expectedAmount: '7500' });
    expect((await summary()).plan).toEqual({ planned: '7500.00', actual: '6000.00', difference: '-1500.00', achievedPercent: '80.00' });

    await ctx.db.query('INSERT INTO income_plans (year, month, income_source_id, expected_amount) VALUES (2026, 9, $1, 6000)', [salary]);
    s = await summary();
    expect(s.bySource[0].plan.achievedPercent).toBe('100.00');
    // A planned source with no income yet still appears.
    await ctx.patch(`/api/income-sources/${freelance}`, { expectedMonthlyAmount: '1000' });
    s = await summary();
    expect(s.bySource.find((l: { id: number }) => l.id === freelance).plan).toMatchObject({ actual: '0.00', achievedPercent: '0.00' });
  });
});

describe('editing income', () => {
  it('updates amount, wallet, source and date — every dependent figure follows', async () => {
    const { body } = await add('1000', '2026-09-10', fawry, salary);
    const id = body.data.id;

    const res = await ctx.patch(`/api/income/${id}`, { amount: '1250.50', walletId: cash, incomeSourceId: freelance, date: '2026-10-02', notes: 'تعديل' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ amount: '1250.50', walletName: 'خزنة', incomeSourceName: 'فريلانس', date: '2026-10-02', notes: 'تعديل' });

    expect(await balanceOf(ctx, fawry)).toBe('0.00');
    expect(await balanceOf(ctx, cash)).toBe('2250.50');
    expect((await summary(2026, 9)).total).toBe('0.00');
    expect((await summary(2026, 10)).bySource[0]).toMatchObject({ name: 'فريلانس', amount: '1250.50' });
  });

  it('only changes the fields sent and audits the change', async () => {
    const { body } = await add('1000', '2026-09-10', fawry, salary, 'ملاحظة');
    await ctx.patch(`/api/income/${body.data.id}`, { amount: '900' });
    const row = (await ctx.get(`/api/income/${body.data.id}`)).body.data;
    expect(row).toMatchObject({ amount: '900.00', notes: 'ملاحظة', walletId: fawry, date: '2026-09-10' });
    const audit = await ctx.db.query<{ old_data: { amount: string } }>(
      `SELECT old_data FROM audit_log WHERE table_name = 'income_transactions' AND action = 'UPDATE'`,
    );
    expect(audit.rows[0]!.old_data.amount).toBe(1000);
  });

  it('validates edits', async () => {
    const { body } = await add('1000');
    const url = `/api/income/${body.data.id}`;
    expect((await ctx.patch(url, { amount: '0' })).status).toBe(400);
    expect((await ctx.patch(url, { amount: '-5' })).status).toBe(400);
    expect((await ctx.patch(url, { walletId: 9999 })).body.error.rule).toBe('INVALID_REFERENCE');
    expect((await ctx.patch(url, { date: '2024-12-31' })).status).toBe(422); // before wallet opening date
    expect((await ctx.patch('/api/income/9999', { amount: '1' })).status).toBe(404);
  });

  it('allows correcting income whose wallet was archived, but not moving income to an archived wallet', async () => {
    const { body } = await add('1000');
    // A wallet must be emptied before it can be archived.
    await ctx.post('/api/transfers', { date: '2026-09-02', amount: '1000', fromWalletId: fawry, toWalletId: cash });
    expect((await ctx.patch(`/api/wallets/${fawry}`, { status: 'archived' })).status).toBe(200);
    expect((await ctx.patch(`/api/income/${body.data.id}`, { amount: '1100' })).status).toBe(200);
    const other = await add('5', '2026-09-02', cash);
    expect((await ctx.patch(`/api/income/${other.body.data.id}`, { walletId: fawry })).body.error.rule).toBe('ARCHIVED_REFERENCE');
  });
});

describe('deleting income', () => {
  it('removes it from balances and totals, keeping an audit copy', async () => {
    const keep = await add('300', '2026-09-01');
    const remove = await add('700', '2026-09-02');
    expect((await ctx.del(`/api/income/${remove.body.data.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, fawry)).toBe('300.00');
    expect((await summary()).total).toBe('300.00');
    expect((await ctx.get(`/api/income/${remove.body.data.id}`)).status).toBe(404);
    expect((await ctx.get(`/api/income/${keep.body.data.id}`)).status).toBe(200);
    const audit = await ctx.db.query(`SELECT 1 FROM audit_log WHERE table_name = 'income_transactions' AND action = 'DELETE'`);
    expect(audit.rows).toHaveLength(1);
    expect((await ctx.del('/api/income/9999')).status).toBe(404);
  });

  it('locks income generated by a certificate return', async () => {
    const cert = await ctx.post('/api/certificates', {
      certificateNumber: 'C-1',
      principal: '100000',
      annualRatePercent: '27',
      maturityDate: '2027-08-15',
      durationYears: 1,
    });
    const received = await ctx.post(`/api/certificates/${cert.body.data.id}/returns/${cert.body.data.returns[0].id}/receive`, {
      receivedDate: '2026-11-15',
      walletId: fawry,
    });
    const incomeId = received.body.data.returns[0].incomeTransactionId;
    expect((await ctx.get(`/api/income/${incomeId}`)).body.data).toMatchObject({ linkedTo: 'certificate', incomeSourceName: 'عائد شهادات' });
    expect((await ctx.patch(`/api/income/${incomeId}`, { amount: '1' })).body.error.rule).toBe('LINKED_RECORD');
    expect((await ctx.del(`/api/income/${incomeId}`)).body.error.rule).toBe('LINKED_RECORD');
  });
});

describe('listing and filters', () => {
  beforeEach(async () => {
    await add('100', '2026-08-31', fawry, salary, 'أغسطس');
    await add('200', '2026-09-01', fawry, salary, 'قبض اليوم');
    await add('300', '2026-09-15', cash, freelance, 'مشروع موقع');
    await add('400', '2026-09-30', cash, family, 'هدية');
    await add('500', '2026-10-01', fawry, freelance);
  });
  const amounts = (page: { items: { amount: string }[] }) => page.items.map((i) => i.amount);

  it('filters by month/year with total count and total amount', async () => {
    const page = await list('year=2026&month=9');
    expect(page).toMatchObject({ total: 3, totalAmount: '900.00', page: 1 });
    expect(amounts(page)).toEqual(['400.00', '300.00', '200.00']); // newest first by default
  });

  it('filters by year and by date range', async () => {
    expect((await list('year=2026')).total).toBe(5);
    expect(amounts(await list('from=2026-09-01&to=2026-09-15&sortDir=asc'))).toEqual(['200.00', '300.00']);
    expect((await list('from=2026-09-30')).total).toBe(2);
    expect((await ctx.get('/api/income?from=2026-09-30&to=2026-09-01')).status).toBe(400);
    expect((await ctx.get('/api/income?month=9')).status).toBe(400);
  });

  it('filters by wallet and by source', async () => {
    expect(amounts(await list(`walletId=${cash}`))).toEqual(['400.00', '300.00']);
    expect(amounts(await list(`incomeSourceId=${freelance}&sortDir=asc`))).toEqual(['300.00', '500.00']);
    expect((await list(`year=2026&month=9&walletId=${fawry}&incomeSourceId=${salary}`)).totalAmount).toBe('200.00');
  });

  it('searches notes, wallet and source names and amounts', async () => {
    expect(amounts(await list('search=مشروع'))).toEqual(['300.00']);
    expect((await list('search=فريلانس')).total).toBe(2);
    expect((await list('search=خزنة')).total).toBe(2);
    expect(amounts(await list('search=400'))).toEqual(['400.00']);
  });

  it('sorts and paginates', async () => {
    expect(amounts(await list('sortBy=amount&sortDir=desc'))).toEqual(['500.00', '400.00', '300.00', '200.00', '100.00']);
    const p2 = await list('sortBy=amount&sortDir=asc&pageSize=2&page=2');
    expect(amounts(p2)).toEqual(['300.00', '400.00']);
    expect(p2).toMatchObject({ total: 5, totalAmount: '1500.00' });
    expect((await list('sortBy=source&sortDir=asc')).items[0].incomeSourceName).toBe('فريلانس');
    expect((await ctx.get('/api/income?sortBy=hack')).status).toBe(400);
  });
});
