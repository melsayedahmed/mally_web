import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '10000.00', '2026-01-01');
  bank = await createWallet(ctx, 'البنك', '0.00', '2026-01-01');
});
afterEach(() => ctx.close());

const dashboard = async (month = 9) => (await ctx.get(`/api/dashboard?year=2026&month=${month}`)).body.data;

// ======================================================================= loans

describe('loans (سلف)', () => {
  const give = (principal: string, date = '2026-09-01', borrowerName = 'أحمد', walletId = cash, extra = {}) =>
    ctx.post('/api/loans', { date, borrowerName, walletId, principal, ...extra });
  const summary = async (month = 9) => (await ctx.get(`/api/loans/summary?year=2026&month=${month}`)).body.data;

  it('creating a loan reduces the wallet and is not an expense', async () => {
    const res = await give('2500', '2026-09-01', 'أحمد', cash, { dueDate: '2026-10-01', notes: 'سلفة' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      personName: 'أحمد',
      principal: '2500.00',
      settled: '0.00',
      remaining: '2500.00',
      status: 'open',
      walletName: 'Cash',
      dueDate: '2026-10-01',
      repayments: [],
    });
    expect(await balanceOf(ctx, cash)).toBe('7500.00');
    expect((await dashboard()).cashflow.totalExpenses).toBe('0.00');
  });

  it('outstanding loans = SUM of loans with status لم تُرد', async () => {
    await give('1000');
    await give('2500.50', '2026-09-02', 'سارة');
    const settled = await give('300', '2026-09-03', 'محمود');
    await ctx.post(`/api/loans/${settled.body.data.id}/repayments`, { date: '2026-09-04', amount: '300', walletId: cash });

    const s = await summary();
    expect(s).toMatchObject({ outstanding: '3500.50', openCount: 2, settledCount: 1 });
    expect(s.period).toMatchObject({ principal: '3800.50', principalCount: 3, repaid: '300.00', repaidCount: 1 });
    expect((await dashboard()).position.receivables).toBe('3500.50');
  });

  it('returning a loan increases the receiving wallet, closes the loan and is not income', async () => {
    const { body } = await give('2000', '2026-09-01');
    const res = await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-09-20', amount: '2000', walletId: bank, notes: 'رجعها' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'settled', remaining: '0.00', lastRepaymentDate: '2026-09-20' });
    expect(res.body.data.repayments[0]).toMatchObject({ amount: '2000.00', walletName: 'البنك', notes: 'رجعها' });
    expect(await balanceOf(ctx, cash)).toBe('8000.00');
    expect(await balanceOf(ctx, bank)).toBe('2000.00');
    const d = await dashboard();
    expect(d.cashflow.totalIncome).toBe('0.00');
    expect(d.position.receivables).toBe('0.00');
    expect((await summary()).outstanding).toBe('0.00');
  });

  it('supports partial returns: stays لم تُرد until fully returned', async () => {
    const { body } = await give('1000');
    const p = await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-09-10', amount: '400', walletId: cash });
    expect(p.body.data).toMatchObject({ status: 'open', settled: '400.00', remaining: '600.00', settledPercent: '40.00' });
    expect((await summary()).outstanding).toBe('600.00');
    const over = await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-09-11', amount: '600.01', walletId: cash });
    expect(over.body.error.rule).toBe('OVERPAYMENT');
  });

  it('editing a repayment updates wallets and status', async () => {
    const { body } = await give('1000');
    const r = await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-09-10', amount: '1000', walletId: cash });
    const repaymentId = r.body.data.repayments[0].id;
    const url = `/api/loans/${body.data.id}/repayments/${repaymentId}`;

    const edited = await ctx.patch(url, { amount: '700', walletId: bank, date: '2026-09-12' });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ status: 'open', remaining: '300.00' });
    expect(await balanceOf(ctx, cash)).toBe('9000.00');
    expect(await balanceOf(ctx, bank)).toBe('700.00');

    expect((await ctx.patch(url, { amount: '1000.01' })).body.error.rule).toBe('OVERPAYMENT');
    expect((await ctx.patch(url, { date: '2026-08-31' })).status).toBe(422); // before the loan
    expect((await ctx.patch(url, { amount: '1000' })).body.data.status).toBe('settled');

    const removed = await ctx.del(url);
    expect(removed.body.data).toMatchObject({ status: 'open', remaining: '1000.00', repayments: [] });
    expect(await balanceOf(ctx, bank)).toBe('0.00');
  });

  it('editing a loan validates against repayments and re-derives status', async () => {
    const { body } = await give('1000', '2026-09-05');
    const url = `/api/loans/${body.data.id}`;
    await ctx.post(`${url}/repayments`, { date: '2026-09-10', amount: '600', walletId: cash });

    const edited = await ctx.patch(url, { borrowerName: 'أحمد علي', principal: '600', walletId: bank });
    expect(edited.body.data).toMatchObject({ personName: 'أحمد علي', principal: '600.00', status: 'settled', walletName: 'البنك' });
    expect(await balanceOf(ctx, bank)).toBe('-600.00');
    expect(await balanceOf(ctx, cash)).toBe('10600.00');

    expect((await ctx.patch(url, { principal: '599.99' })).body.error.rule).toBe('OVERPAYMENT');
    expect((await ctx.patch(url, { date: '2026-09-11' })).status).toBe(422); // after first repayment
    expect((await ctx.patch(url, { dueDate: '2026-09-01' })).status).toBe(422); // before loan date
    expect((await ctx.patch(url, { principal: '800' })).body.data.status).toBe('open');
  });

  it('deleting a loan removes it with its repayments and reverses every wallet effect', async () => {
    const { body } = await give('1000');
    await ctx.post(`/api/loans/${body.data.id}/repayments`, { date: '2026-09-10', amount: '250', walletId: bank });
    expect((await ctx.del(`/api/loans/${body.data.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
    expect(await balanceOf(ctx, bank)).toBe('0.00');
    expect(await count(ctx, 'loans')).toBe(0);
    expect(await count(ctx, 'loan_repayments')).toBe(0);
    expect((await ctx.get(`/api/loans/${body.data.id}`)).status).toBe(404);
  });

  it('filters by month/year of the loan date, status, wallet and person', async () => {
    await give('100', '2026-08-31', 'أحمد');
    await give('200', '2026-09-01', 'سارة');
    const done = await give('300', '2026-09-30', 'أحمد', bank);
    await ctx.post(`/api/loans/${done.body.data.id}/repayments`, { date: '2026-10-02', amount: '300', walletId: cash });
    await give('400', '2026-10-01', 'منى');

    const sep = (await ctx.get('/api/loans?year=2026&month=9')).body.data;
    expect(sep).toMatchObject({ total: 2, totalPrincipal: '500.00', totalRemaining: '200.00' });
    expect((await ctx.get('/api/loans?year=2026')).body.data.total).toBe(4);
    expect((await ctx.get('/api/loans?status=open')).body.data.total).toBe(3);
    const settled = (await ctx.get('/api/loans?status=settled')).body.data;
    expect(settled.items.map((l: { principal: string; status: string }) => [l.principal, l.status])).toEqual([['300.00', 'settled']]);
    expect((await ctx.get('/api/loans?search=أحمد')).body.data.total).toBe(2);
    expect((await ctx.get(`/api/loans?walletId=${bank}`)).body.data.total).toBe(1);
    expect((await ctx.get('/api/loans?sortBy=principal&sortDir=asc')).body.data.items.map((l: { principal: string }) => l.principal)).toEqual([
      '100.00',
      '200.00',
      '300.00',
      '400.00',
    ]);
    expect((await ctx.get('/api/loans?month=9')).status).toBe(400);
  });

  it('flags overdue open loans', async () => {
    const { body } = await give('100', '2026-01-01', 'أحمد', cash, { dueDate: '2026-02-01' });
    expect(body.data.isOverdue).toBe(true);
    expect((await summary()).overdueCount).toBe(1);
  });

  it('validates input', async () => {
    const missing = await ctx.post('/api/loans', {});
    expect(Object.keys(missing.body.error.fields).sort()).toEqual(['borrowerName', 'date', 'principal', 'walletId']);
    expect((await give('0')).status).toBe(400);
    expect((await give('-1')).status).toBe(400);
    expect((await give('100', '2026-09-01', 'أحمد', 999)).body.error.rule).toBe('INVALID_REFERENCE');
  });
});

// ======================================================================= debts

describe('debts (ديون)', () => {
  const borrow = (principal: string, date = '2026-09-01', lenderName = 'محمد', walletId = cash) =>
    ctx.post('/api/debts', { date, lenderName, walletId, principal });
  const summary = async () => (await ctx.get('/api/debts/summary?year=2026&month=9')).body.data;

  it('receiving a debt increases the wallet and the liability, not income', async () => {
    const res = await borrow('3000');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ personName: 'محمد', status: 'open', remaining: '3000.00' });
    expect(await balanceOf(ctx, cash)).toBe('13000.00');
    const d = await dashboard();
    expect(d.cashflow.totalIncome).toBe('0.00');
    expect(d.position.liabilities).toBe('3000.00');
    expect((await summary()).outstanding).toBe('3000.00');
  });

  it('repayment decreases the wallet and the liability, not an expense', async () => {
    const { body } = await borrow('3000');
    const r = await ctx.post(`/api/debts/${body.data.id}/repayments`, { date: '2026-09-15', amount: '1000', walletId: bank });
    expect(r.body.data).toMatchObject({ status: 'open', remaining: '2000.00' });
    expect(await balanceOf(ctx, bank)).toBe('-1000.00');
    const d = await dashboard();
    expect(d.cashflow.totalExpenses).toBe('0.00');
    expect(d.position.liabilities).toBe('2000.00');

    const full = await ctx.post(`/api/debts/${body.data.id}/repayments`, { date: '2026-09-20', amount: '2000', walletId: cash });
    expect(full.body.data.status).toBe('settled');
    expect((await summary()).outstanding).toBe('0.00');
    expect((await dashboard()).position.liabilities).toBe('0.00');
  });

  it('outstanding debt = SUM of debts with status لسه عليا', async () => {
    await borrow('1000');
    await borrow('500.25', '2026-09-05', 'خالد');
    const paid = await borrow('200', '2026-09-06', 'منى');
    await ctx.post(`/api/debts/${paid.body.data.id}/repayments`, { date: '2026-09-07', amount: '200', walletId: cash });
    expect(await summary()).toMatchObject({ outstanding: '1500.25', openCount: 2, settledCount: 1 });
  });

  it('can be edited', async () => {
    const { body } = await borrow('3000');
    const res = await ctx.patch(`/api/debts/${body.data.id}`, { lenderName: 'محمد حسن', principal: '3500', walletId: bank, dueDate: '2026-12-31' });
    expect(res.body.data).toMatchObject({ personName: 'محمد حسن', principal: '3500.00', walletName: 'البنك', dueDate: '2026-12-31' });
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
    expect(await balanceOf(ctx, bank)).toBe('3500.00');
    expect((await dashboard()).position.liabilities).toBe('3500.00');
  });

  it('can be deleted together with its repayments', async () => {
    const { body } = await borrow('3000');
    await ctx.post(`/api/debts/${body.data.id}/repayments`, { date: '2026-09-15', amount: '1000', walletId: cash });
    expect((await ctx.del(`/api/debts/${body.data.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, cash)).toBe('10000.00');
    expect(await count(ctx, 'debt_repayments')).toBe(0);
    expect((await dashboard()).position.liabilities).toBe('0.00');
  });

  it('rejects overpaying a debt', async () => {
    const { body } = await borrow('100');
    const res = await ctx.post(`/api/debts/${body.data.id}/repayments`, { date: '2026-09-02', amount: '100.01', walletId: cash });
    expect(res.body.error.rule).toBe('OVERPAYMENT');
    expect(await count(ctx, 'debt_repayments')).toBe(0);
  });
});
