/**
 * Feature-by-feature verification — the edge states not covered by the
 * module suites: empty database, archived entities with history, settled /
 * completed / matured records, very large values and zero plans.
 */
import { addMonths, today } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async <T extends { status: number; body: any }>(p: Promise<T>): Promise<T['body']['data']> => {
  const res = await p;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data;
};

describe('empty database', () => {
  it('every read endpoint answers with zeros and empty lists, never an error', async () => {
    const period = 'year=2026&month=2';
    const urls = [
      '/api/settings', '/api/settings/statuses', '/api/config', '/api/categories', '/api/income-sources',
      '/api/wallets', `/api/income?${period}`, `/api/expenses?${period}`, `/api/income/summary?${period}`,
      `/api/expenses/summary?${period}`, `/api/transfers?${period}`, `/api/loans?${period}`, `/api/debts?${period}`,
      `/api/loans/summary?${period}`, `/api/debts/summary?${period}`, '/api/associations', `/api/associations/obligations?${period}`,
      `/api/budgets?${period}`, '/api/income-plans?year=2026', '/api/payday', '/api/gold', '/api/gold/weight-prices',
      '/api/certificates', `/api/dashboard?${period}`, `/api/dashboard/overview?${period}`, `/api/reports/monthly?${period}`,
      '/api/reports/annual?year=2026', `/api/ledger?${period}`,
    ];
    for (const url of urls) expect((await ctx.get(url)).status, url).toBe(200);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/reports/monthly/export.csv?${period}` });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('الملخص,إجمالي الدخل,0.00');

    const o = await ok(ctx.get(`/api/dashboard/overview?${period}`));
    expect(o.kpis).toMatchObject({ monthlyIncome: '0.00', monthlyExpenses: '0.00', net: '0.00', outstandingLoans: '0.00', outstandingDebts: '0.00', associationRemaining: '0.00' });
    expect(o.savings).toMatchObject({ ratePercent: null, state: 'break_even' });
    expect(o.topExpenses).toEqual([]);
    const r = await ok(ctx.get(`/api/reports/monthly?${period}`));
    expect(r.statistics).toMatchObject({ highestSpendingCategory: null, averageDailySpending: '0.00', totalTransactions: 0, daysInMonth: 28 });
    expect(r.budget.overallUsagePercent).toBeNull();
    const a = await ok(ctx.get('/api/reports/annual?year=2026'));
    expect(a).toMatchObject({ activeMonths: 0, averageMonthlyIncome: null, averageMonthlyExpenses: null });
    expect(a.totals).toMatchObject({ totalIncome: '0.00', totalExpenses: '0.00', net: '0.00' });
    const g = await ok(ctx.get('/api/gold'));
    expect(g.summary).toMatchObject({ transactionCount: 0, totalGrams: '0.000', totalInvested: '0.00', totalProfit: '0.00' });
    const c = await ok(ctx.get('/api/certificates'));
    expect(c.summary).toMatchObject({ count: 0, totalPrincipal: '0.00', heldPrincipal: '0.00' });
  });
});

describe('archived and inactive entities with history', () => {
  let wallet: number;
  let other: number;
  let food: number;
  let salary: number;
  beforeEach(async () => {
    wallet = await createWallet(ctx, 'قديمة', '1000.00', '2025-01-01');
    other = await createWallet(ctx, 'جديدة', '0.00', '2025-01-01');
    food = await idOf(ctx, 'expense_categories', 'أكل');
    salary = await idOf(ctx, 'income_sources', 'مرتب');
  });

  it('a wallet that still holds money cannot be archived (money would vanish from totals)', async () => {
    const res = await ctx.patch(`/api/wallets/${wallet}`, { status: 'archived' });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ rule: 'INVALID_STATE', fields: { status: expect.stringMatching(/رصيد/) } });
    expect((await ok(ctx.get(`/api/wallets/${wallet}`))).status).toBe('active'); // nothing changed
    // Zeroing the opening balance and archiving in one patch is judged on the resulting balance.
    expect((await ctx.patch(`/api/wallets/${wallet}`, { openingBalance: '0', status: 'archived' })).status).toBe(200);
    await ok(ctx.patch(`/api/wallets/${wallet}`, { openingBalance: '1000', status: 'active' }));
    // Created already archived with money: refused too.
    expect((await ctx.post('/api/wallets', { name: 'مؤرشفة', type: 'cash', openingBalance: '5', openingDate: '2026-01-01', status: 'archived' })).status).toBe(422);
    // Once emptied by a transfer, it can be archived and every total is unchanged.
    const before = (await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'))).kpis.totalWalletBalance;
    await ok(ctx.post('/api/transfers', { date: '2026-03-01', amount: '1000', fromWalletId: wallet, toWalletId: other }));
    expect((await ctx.patch(`/api/wallets/${wallet}`, { status: 'archived' })).status).toBe(200);
    expect((await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'))).kpis.totalWalletBalance).toBe(before);
  });

  it('historical rows that reference an archived category/source/wallet stay readable and editable', async () => {
    const exp = await ok(ctx.post('/api/expenses', { date: '2026-03-02', amount: '100', walletId: other, categoryId: food }));
    const inc = await ok(ctx.post('/api/income', { date: '2026-03-02', amount: '500', walletId: other, incomeSourceId: salary }));
    await ok(ctx.patch(`/api/categories/${food}`, { status: 'archived' }));
    await ok(ctx.patch(`/api/income-sources/${salary}`, { status: 'archived' }));

    expect(await ok(ctx.get(`/api/expenses/${exp.id}`))).toMatchObject({ categoryName: 'أكل', amount: '100.00' });
    expect(await ok(ctx.get(`/api/income/${inc.id}`))).toMatchObject({ incomeSourceName: 'مرتب' });
    // Editing other fields of a historical row keeps its archived reference.
    expect((await ctx.patch(`/api/expenses/${exp.id}`, { amount: '120', notes: 'تصحيح' })).status).toBe(200);
    expect((await ctx.patch(`/api/income/${inc.id}`, { amount: '550' })).status).toBe(200);
    // …but new rows cannot use the archived entities.
    expect((await ctx.post('/api/expenses', { date: '2026-03-03', amount: '1', walletId: other, categoryId: food })).status).toBe(422);
    expect((await ctx.post('/api/income', { date: '2026-03-03', amount: '1', walletId: other, incomeSourceId: salary })).status).toBe(422);
    // Reports still count the history.
    const o = await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'));
    expect(o.kpis).toMatchObject({ monthlyIncome: '550.00', monthlyExpenses: '120.00' });
    expect(o.expensesByCategory.map((c: { name: string }) => c.name)).toContain('أكل');
  });
});

describe('settled, completed and matured records', () => {
  let cash: number;
  beforeEach(async () => {
    cash = await createWallet(ctx, 'خزنة', '100000.00', '2025-01-01');
  });

  it('a fully repaid loan is تم ردها, leaves the outstanding total and accepts no more repayments', async () => {
    const loan = await ok(ctx.post('/api/loans', { date: '2026-03-01', borrowerName: 'أحمد', walletId: cash, principal: '500.50' }));
    await ok(ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-03-05', amount: '500.50', walletId: cash }));
    expect((await ok(ctx.get(`/api/loans/${loan.id}`))).status).toBe('settled');
    expect((await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'))).kpis.outstandingLoans).toBe('0.00');
    expect((await ctx.post(`/api/loans/${loan.id}/repayments`, { date: '2026-03-06', amount: '0.01', walletId: cash })).status).toBe(422);
  });

  it('a fully repaid debt is اتسددت and accepts no more repayments', async () => {
    const debt = await ok(ctx.post('/api/debts', { date: '2026-03-01', lenderName: 'محمد', walletId: cash, principal: '999.99' }));
    await ok(ctx.post(`/api/debts/${debt.id}/repayments`, { date: '2026-03-05', amount: '999.99', walletId: cash }));
    expect((await ok(ctx.get(`/api/debts/${debt.id}`))).status).toBe('settled');
    expect((await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'))).kpis.outstandingDebts).toBe('0.00');
    expect((await ctx.post(`/api/debts/${debt.id}/repayments`, { date: '2026-03-06', amount: '0.01', walletId: cash })).status).toBe(422);
  });

  it('a completed association takes no more payments and no longer counts as an obligation', async () => {
    const a = await ok(ctx.post('/api/associations', { name: 'منتهية', installmentAmount: '1000', installmentsCount: 2, startDate: '2026-01-01', currentInstallment: 1 }));
    await ok(ctx.post(`/api/associations/${a.id}/payments`, { date: '2026-02-01', walletId: cash }));
    const done = await ok(ctx.get(`/api/associations/${a.id}`));
    expect(done).toMatchObject({ status: 'completed', remainingAmount: '0.00', paidAmount: '2000.00' });
    expect((await ctx.post(`/api/associations/${a.id}/payments`, { date: '2026-03-01', walletId: cash })).status).toBe(422);
    expect((await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'))).kpis.associationRemaining).toBe('0.00');
    expect((await ok(ctx.get('/api/associations/obligations?year=2026&month=3'))).items ?? []).toEqual([]);
  });

  it('a matured certificate is مستحقة; redemption returns the principal once and leaves the investment value', async () => {
    const maturity = addMonths(today(), -1);
    const c = await ok(ctx.post('/api/certificates', { certificateNumber: 'M1', principal: '10000', annualRatePercent: '20', maturityDate: maturity, durationYears: 1 }));
    expect(c.status).toBe('matured');
    expect(c.daysRemaining).toBeLessThanOrEqual(0);
    const before = (await ok(ctx.get(`/api/wallets/${cash}`))).balance.balance;
    await ok(ctx.post(`/api/certificates/${c.id}/redeem`, { date: maturity, walletId: cash }));
    expect((await ok(ctx.get(`/api/wallets/${cash}`))).balance.balance).toBe((Number(before) + 10000).toFixed(2));
    expect((await ctx.post(`/api/certificates/${c.id}/redeem`, { date: maturity, walletId: cash })).status).toBe(422);
    expect((await ok(ctx.get('/api/certificates'))).summary.heldPrincipal).toBe('0.00');
    // Undo the redemption restores the previous state exactly.
    expect((await ctx.del(`/api/certificates/${c.id}/redeem`)).status).toBeLessThan(300);
    expect((await ok(ctx.get(`/api/wallets/${cash}`))).balance.balance).toBe(before);
  });
});

describe('extreme and zero values', () => {
  it('balances beyond the per-transaction limit are still exact', async () => {
    const w = await createWallet(ctx, 'كبيرة', '0.00', '2025-01-01');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    for (let i = 0; i < 3; i++) await ok(ctx.post('/api/income', { date: '2026-03-01', amount: '999999999999.99', walletId: w, incomeSourceId: salary }));
    expect((await ctx.post('/api/income', { date: '2026-03-01', amount: '1000000000000.00', walletId: w, incomeSourceId: salary })).status).toBe(400);
    expect((await ok(ctx.get(`/api/wallets/${w}`))).balance.balance).toBe('2999999999999.97');
    const o = await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'));
    expect(o.kpis.monthlyIncome).toBe('2999999999999.97');
    expect((await ok(ctx.get('/api/reports/annual?year=2026'))).totals.totalIncome).toBe('2999999999999.97');
  });

  it('a zero income plan is valid: no income → مطابق, any income → أعلى من المتوقع', async () => {
    await ok(ctx.put('/api/income-plans/2026/3', { expectedAmount: '0' }));
    const month = async () => (await ok(ctx.get('/api/income-plans?year=2026'))).months[2];
    expect(await month()).toMatchObject({ expected: '0.00', actual: '0.00', status: 'matched' });
    const w = await createWallet(ctx, 'خ', '0.00', '2025-01-01');
    await ok(ctx.post('/api/income', { date: '2026-03-10', amount: '0.01', walletId: w, incomeSourceId: await idOf(ctx, 'income_sources', 'مرتب') }));
    expect((await month()).status).toBe('above');
  });

  it('expenses greater than income: negative net, deficit and no savings rate when income is 0', async () => {
    const w = await createWallet(ctx, 'خ', '5000.00', '2025-01-01');
    await ok(ctx.post('/api/income', { date: '2026-03-01', amount: '1000', walletId: w, incomeSourceId: await idOf(ctx, 'income_sources', 'مرتب') }));
    await ok(ctx.post('/api/expenses', { date: '2026-03-02', amount: '1500.50', walletId: w, categoryId: await idOf(ctx, 'expense_categories', 'أكل') }));
    const r = await ok(ctx.get('/api/reports/monthly?year=2026&month=3'));
    expect(r.summary).toMatchObject({ net: '-500.50', savingsRatePercent: '-50.05' });
    const o = await ok(ctx.get('/api/dashboard/overview?year=2026&month=3'));
    expect(o.savings).toMatchObject({ state: 'deficit', deficit: '500.50' });
  });
});
