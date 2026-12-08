/**
 * Refunds of an expense (P1·S10). A refund is money given back for something bought: the wallet it came into gains
 * it, net worth rises by it, and spending falls by it in the expense's category in the month the money came back —
 * budgets, monthly reports, summaries and the financial reports alike. Income never counts it. All refunds of an
 * expense never exceed it, never come before it, never go into a credit card or another currency, and only ordinary
 * spending is refunded. An expense with refunds is not deleted, and its amount never goes below what was refunded.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildExport } from '../src/import-export/export-data';
import { type TestContext, balanceOf, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
let bank: number;
let cash: number;
let food: number;
let salary: number;

async function ok<R = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<R> {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body?.data as R;
}
async function refused(p: Promise<{ status: number; body: any }>, status: number, message: RegExp, field?: string) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error.message).toMatch(message);
  if (field) expect(Object.keys(res.body.error.fields ?? {})).toEqual([field]);
}
const expense = (body: Record<string, unknown> = {}) => ok<any>(ctx.post('/api/expenses', { date: '2026-03-10', amount: '1000.00', walletId: bank, categoryId: food, ...body }), 201);
const refund = (expenseId: number, body: Record<string, unknown> = {}) => ctx.post(`/api/expenses/${expenseId}/refunds`, { date: '2026-04-05', amount: '400.00', ...body });
const month = (m: number) => ok<any>(ctx.get(`/api/reports/monthly?year=2026&month=${m}`));
/** The month's spending in «أكل» (the dashboard's monthly summary). */
const foodIn = async (m: number) => (await ok<any>(ctx.get(`/api/dashboard?year=2026&month=${m}`))).expensesByCategory.find((c: any) => c.id === food)?.amount ?? '0.00';

beforeEach(async () => {
  ctx = await createTestContext();
  bank = await createWallet(ctx, 'حساب البنك', '10000.00');
  cash = await createWallet(ctx, 'خزنة البيت', '500.00');
  food = await idOf(ctx, 'expense_categories', 'أكل');
  salary = await idOf(ctx, 'income_sources', 'مرتب');
  await ok(ctx.post('/api/income', { date: '2026-03-01', amount: '5000.00', walletId: bank, incomeSourceId: salary }), 201);
});
afterEach(async () => ctx.close());

describe('a refund', () => {
  it('gives the money back to the wallet and lowers spending in the month it came, in the expense’s category; income never changes', async () => {
    const e = await expense();
    const march = await month(3);
    const aprilBefore = await month(4);
    expect(await balanceOf(ctx, bank)).toBe('14000.00');

    const r = await ok<any>(refund(e.id, { walletId: cash }), 201);
    expect(r).toMatchObject({ expenseId: e.id, walletId: cash, walletName: 'خزنة البيت', date: '2026-04-05', amount: '400.00' });
    // The wallet the money came into gains it; the expense's own wallet is as it was.
    expect(await balanceOf(ctx, cash)).toBe('900.00');
    expect(await balanceOf(ctx, bank)).toBe('14000.00');
    // March (the expense's month) is exactly as before; April's spending falls by it, in «أكل»; income never moves.
    expect((await month(3)).summary).toEqual(march.summary);
    const april = await month(4);
    expect(april.summary.totalIncome).toBe(aprilBefore.summary.totalIncome);
    expect(april.summary.totalExpenses).toBe('-400.00');
    expect(await foodIn(4)).toBe('-400.00');
    expect(await foodIn(3)).toBe('1000.00');
    // The budget's actual for «أكل» in April falls by it.
    const budget = await ok<any>(ctx.get('/api/budgets?year=2026&month=4'));
    expect(budget.lines.find((c: any) => c.categoryId === food)).toMatchObject({ actual: '-400.00', count: 0 });
    // Listed with what is left to refund.
    const list = await ok<any>(ctx.get(`/api/expenses/${e.id}/refunds`));
    expect(list).toMatchObject({ expenseAmount: '1000.00', refunded: '400.00', remaining: '600.00', notRefundable: null });
    expect(list.refunds.map((x: any) => x.id)).toEqual([r.id]);
    // The statement shows it on its day.
    const statement = await ok<any>(ctx.get(`/api/wallets/${cash}/statement?year=2026&month=4`));
    expect(statement.statement.entries.map((x: any) => [x.kind, x.amount])).toEqual([['expense_refund', '400.00']]);
  });

  it('partial then full; never more than the expense; a repeated request records it once; removing it restores everything', async () => {
    const e = await expense();
    const before = { bank: await balanceOf(ctx, bank), april: (await month(4)).summary };
    const requestId = randomUUID();
    const first = await ok<any>(refund(e.id, { amount: '300.00', requestId }), 201);
    expect((await ok<any>(refund(e.id, { amount: '300.00', requestId }), 201)).id).toBe(first.id);
    await ok(refund(e.id, { amount: '700.00' }), 201);
    await refused(refund(e.id, { amount: '0.01' }), 422, /لا يتجاوز مبلغ المصروف/, 'amount');
    expect(await balanceOf(ctx, bank)).toBe('15000.00');
    await ok(ctx.del(`/api/refunds/${first.id}`), 204);
    const left = await ok<any>(ctx.get(`/api/expenses/${e.id}/refunds`));
    await ok(ctx.del(`/api/refunds/${left.refunds[0].id}`), 204);
    expect(await balanceOf(ctx, bank)).toBe(before.bank);
    expect((await month(4)).summary).toEqual(before.april);
  });

  it('is refused before the expense’s date, into a credit card, in another currency, or on a card purchase (a fee or linked expense is refused by its link the same way)', async () => {
    const e = await expense();
    await refused(refund(e.id, { date: '2026-03-09' }), 422, /قبل تاريخ المصروف/, 'date');
    const visa = await ok<{ id: number; walletId: number }>(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }), 201);
    await refused(refund(e.id, { walletId: visa.walletId }), 422, /ليس بطاقة ائتمانية/, 'walletId');
    const usd = await ok<{ id: number }>(ctx.post('/api/wallets', { name: 'دولار', type: 'cash', openingBalance: '0', openingDate: '2026-01-01', currency: 'USD' }), 201);
    await refused(refund(e.id, { walletId: usd.id }), 422, /بعملة المصروف/, 'walletId');
    const onCard = await expense({ walletId: visa.walletId, amount: '200.00' });
    await refused(refund(onCard.id, { amount: '50.00' }), 422, /صفحة البطاقة/);
    expect((await ok<any>(ctx.get(`/api/expenses/${onCard.id}/refunds`))).notRefundable).toMatch(/صفحة البطاقة/);
    const transfer = await ok<any>(ctx.post('/api/transfers', { date: '2026-03-11', amount: '100.00', fromWalletId: bank, toWalletId: cash, applyFee: false }), 201);
    expect(transfer.feeExpenseId).toBeNull();
    const fee = await ok<any>(ctx.post('/api/expenses', { date: '2026-03-12', amount: '100.00', walletId: bank, categoryId: food, applyFee: false }), 201);
    expect(fee.linkedTo).toBeNull();
    // Nothing was written by any refusal.
    expect((await ctx.db.query('SELECT 1 FROM expense_refunds')).rows).toEqual([]);
  });

  it('keeps its expense: never deleted while refunded, its amount never below the refunds, its date never after the first one, never moved onto a card', async () => {
    const e = await expense();
    await ok(refund(e.id, { amount: '400.00' }), 201);
    await refused(ctx.del(`/api/expenses/${e.id}`), 422, /احذفها الأول/);
    await refused(ctx.patch(`/api/expenses/${e.id}`, { amount: '399.99' }), 422, /لا يقل عن المسترد/, 'amount');
    await refused(ctx.patch(`/api/expenses/${e.id}`, { date: '2026-04-06' }), 422, /بعد أول استرداد/, 'date');
    const visa = await ok<{ walletId: number }>(ctx.post('/api/credit-cards', { name: 'فيزا', creditLimit: '10000', repaymentMode: 'purchase_days', repaymentDays: 55, openingDate: '2026-01-01' }), 201);
    await refused(ctx.patch(`/api/expenses/${e.id}`, { walletId: visa.walletId }), 422, /بطاقة ائتمانية/, 'walletId');
    // Every other change still works.
    await ok(ctx.patch(`/api/expenses/${e.id}`, { amount: '400.00', description: 'مشتريات' }));
  });
});

describe('reports', () => {
  it('the financial reports count it as consumption given back (by category, cash flow, savings); reconciled', async () => {
    const e = await expense();
    await ok(refund(e.id, { amount: '250.00', date: '2026-03-20' }), 201);
    const r = await ok<any>(ctx.get('/api/reports/financial?year=2026&month=3&scope=month'));
    expect(r.consumption.consumption).toBe('750.00');
    expect(r.consumption.byCategory.find((c: any) => c.categoryId === food).total).toBe('750.00');
    expect(r.accrual.total).toBe('750.00');
    expect(r.savingsRate.income).toBe('5000.00');
    expect(r.savingsRate.currentExpenses).toBe('750.00');
    expect(r.cashFlow.lines.find((l: any) => l.line === 'consumption')).toMatchObject({ inflow: '250.00', outflow: '1000.00' });
    expect(r.cashFlow.reconciliation.difference).toBe('0.00');
    // The expenses page's month summary and the dashboard read spending the same way.
    const summary = await ok<any>(ctx.get('/api/expenses/summary?year=2026&month=3'));
    expect(summary).toMatchObject({ total: '750.00', count: 1 });
  });

  it('exports what was refunded of each expense (only for an account with refunds)', async () => {
    const e = await expense();
    const plain = await buildExport(ctx.db, { datasets: ['expenses'], range: { from: null, to: null }, summary: false } as any);
    expect(plain.tables[0]!.columns.map((c) => c.key)).not.toContain('refunded');
    await ok(refund(e.id, { amount: '150.00' }), 201);
    const withRefunds = await buildExport(ctx.db, { datasets: ['expenses'], range: { from: null, to: null }, summary: false } as any);
    expect(withRefunds.tables[0]!.rows[0]).toMatchObject({ amount: '1000.00', refunded: '150.00' });
  });
});

describe('isolation', () => {
  it("another account's expenses and refunds are never found", async () => {
    const e = await expense();
    const r = await ok<any>(refund(e.id), 201);
    const other = await ctx.registerUser('other-refund@example.com', testPhone());
    const as = (method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', `/api/expenses/${e.id}/refunds`)).status).toBe(404);
    expect((await as('POST', `/api/expenses/${e.id}/refunds`, { date: '2026-04-05', amount: '1' })).status).toBe(404);
    expect((await as('DELETE', `/api/refunds/${r.id}`)).status).toBe(404);
  });
});
