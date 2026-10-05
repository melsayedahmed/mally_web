import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet, idOf } from './helpers';

let ctx: TestContext;
let cash: number;
let instapay: number;
let vodafone: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'Cash', '5000.00', '2026-01-01');
  instapay = await createWallet(ctx, 'InstaPay', '1000.00', '2026-01-01');
  vodafone = await createWallet(ctx, 'Vodafone', '0.00', '2026-01-01');
});
afterEach(() => ctx.close());

const transfer = (fromWalletId: number, toWalletId: number, amount: string, date = '2026-09-05', notes?: string) =>
  ctx.post('/api/transfers', { date, amount, fromWalletId, toWalletId, notes });

/** Total money across every wallet. */
async function totalMoney(): Promise<string> {
  const wallets = (await ctx.get('/api/wallets')).body.data as { balance: { balance: string } }[];
  const { Money } = await import('@pfm/shared');
  return Money.sum(wallets.map((w) => w.balance.balance)).toString();
}

const dashboard = async (month = 9) => (await ctx.get(`/api/dashboard?year=2026&month=${month}`)).body.data;

describe('wallet balance breakdown', () => {
  it('is calculated from every movement by the engine', async () => {
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.post('/api/income', { date: '2026-09-01', amount: '8000', walletId: cash, incomeSourceId: salary });
    await ctx.post('/api/expenses', { date: '2026-09-02', amount: '1250.50', walletId: cash, categoryId: food });
    await transfer(instapay, cash, '400');
    await transfer(cash, vodafone, '600');
    const loan = await ctx.post('/api/loans', { date: '2026-09-03', borrowerName: 'أحمد', walletId: cash, principal: '1000' });
    await ctx.post(`/api/loans/${loan.body.data.id}/repayments`, { date: '2026-09-10', amount: '300', walletId: cash });
    const debt = await ctx.post('/api/debts', { date: '2026-09-04', lenderName: 'محمد', walletId: cash, principal: '2000' });
    await ctx.post(`/api/debts/${debt.body.data.id}/repayments`, { date: '2026-09-11', amount: '500', walletId: cash });

    const { body } = await ctx.get(`/api/wallets/${cash}`);
    expect(body.data.balance).toMatchObject({
      openingBalance: '5000.00',
      totals: {
        income: '8000.00',
        expense: '1250.50',
        transfer_in: '400.00',
        transfer_out: '600.00',
        loan_given: '1000.00',
        loan_repayment_received: '300.00',
        debt_received: '2000.00',
        debt_repayment: '500.00',
      },
      // 5000 + 8000 − 1250.50 + 400 − 600 − 1000 + 300 + 2000 − 500
      balance: '12349.50',
    });
  });

  it('produces a monthly statement with carried-forward and running balances', async () => {
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    await ctx.post('/api/income', { date: '2026-08-20', amount: '1000', walletId: cash, incomeSourceId: salary, notes: 'أغسطس' });
    await ctx.post('/api/income', { date: '2026-09-01', amount: '8500', walletId: cash, incomeSourceId: salary, notes: 'قبض اليوم' });
    await transfer(cash, instapay, '500', '2026-09-03');
    await ctx.post('/api/income', { date: '2026-10-01', amount: '1', walletId: cash, incomeSourceId: salary });

    const { body } = await ctx.get(`/api/wallets/${cash}/statement?year=2026&month=9`);
    const s = body.data.statement;
    expect(body.data.label).toBe('سبتمبر 2026');
    expect(s.carriedForward).toBe('6000.00');
    expect(s.entries.map((e: { kind: string; counterpart: string; signedAmount: string; balanceAfter: string }) => [e.kind, e.counterpart, e.signedAmount, e.balanceAfter])).toEqual([
      ['income', 'مرتب', '8500.00', '14500.00'],
      ['transfer_out', 'InstaPay', '-500.00', '14000.00'],
    ]);
    expect(s.entries[0].notes).toBe('قبض اليوم');
    expect(s).toMatchObject({ inflow: '8500.00', outflow: '500.00', closingBalance: '14000.00' });
    expect(body.data.wallet.balance.balance).toBe('14001.00'); // current balance includes October
  });
});

describe('transfers', () => {
  it('Cash → InstaPay: source decreases, destination increases', async () => {
    const res = await transfer(cash, instapay, '1500.25', '2026-09-05', 'تحويل للموبايل');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amount: '1500.25', fromWalletName: 'Cash', toWalletName: 'InstaPay', notes: 'تحويل للموبايل' });
    expect(await balanceOf(ctx, cash)).toBe('3499.75');
    expect(await balanceOf(ctx, instapay)).toBe('2500.25');
  });

  it('keeps total money across all wallets unchanged', async () => {
    const before = await totalMoney();
    await transfer(cash, instapay, '1234.56');
    await transfer(instapay, vodafone, '0.01');
    await transfer(vodafone, cash, '0.01', '2026-09-06');
    expect(await totalMoney()).toBe(before);
    expect(before).toBe('6000.00');
  });

  it('has no impact on income, expenses or net income', async () => {
    const before = (await dashboard()).cashflow;
    await transfer(cash, instapay, '2500');
    const after = (await dashboard()).cashflow;
    expect(after).toEqual(before);
    expect(after).toMatchObject({ totalIncome: '0.00', totalExpenses: '0.00', net: '0.00' });
    expect((await ctx.get('/api/reports/annual?year=2026')).body.data.totals).toMatchObject({ totalIncome: '0.00', totalExpenses: '0.00' });
  });

  it('can be edited — both wallets follow, total unchanged', async () => {
    const { body } = await transfer(cash, instapay, '1000');
    const res = await ctx.patch(`/api/transfers/${body.data.id}`, { amount: '250', toWalletId: vodafone, notes: 'تعديل' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ amount: '250.00', toWalletName: 'Vodafone', notes: 'تعديل' });
    expect(await balanceOf(ctx, cash)).toBe('4750.00');
    expect(await balanceOf(ctx, instapay)).toBe('1000.00');
    expect(await balanceOf(ctx, vodafone)).toBe('250.00');
    expect(await totalMoney()).toBe('6000.00');

    // Reversing direction.
    await ctx.patch(`/api/transfers/${body.data.id}`, { fromWalletId: vodafone, toWalletId: cash, amount: '0.50' });
    expect(await balanceOf(ctx, cash)).toBe('5000.50');
    expect(await balanceOf(ctx, vodafone)).toBe('-0.50');
  });

  it('can be deleted — both wallets restored', async () => {
    const { body } = await transfer(cash, instapay, '1000');
    expect((await ctx.del(`/api/transfers/${body.data.id}`)).status).toBe(204);
    expect(await balanceOf(ctx, cash)).toBe('5000.00');
    expect(await balanceOf(ctx, instapay)).toBe('1000.00');
    expect((await ctx.get(`/api/transfers/${body.data.id}`)).status).toBe(404);
    expect((await ctx.del(`/api/transfers/${body.data.id}`)).status).toBe(404);
  });

  it('rejects same-wallet transfers on create and edit', async () => {
    const res = await transfer(cash, cash, '10');
    expect(res.status).toBe(400);
    expect(res.body.error.fields.toWalletId).toBe('لا يمكن التحويل إلى نفس المحفظة');
    const ok = await transfer(cash, instapay, '10');
    const edit = await ctx.patch(`/api/transfers/${ok.body.data.id}`, { toWalletId: cash });
    expect(edit.body.error.rule).toBe('SAME_WALLET_TRANSFER');
    expect(await balanceOf(ctx, instapay)).toBe('1010.00');
  });

  it('rejects zero/negative amounts and missing fields', async () => {
    for (const amount of ['0', '-5']) expect((await transfer(cash, instapay, amount)).status).toBe(400);
    const missing = await ctx.post('/api/transfers', { amount: '10' });
    expect(Object.keys(missing.body.error.fields).sort()).toEqual(['date', 'fromWalletId', 'toWalletId']);
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
  });

  it('rejects unknown or inactive wallets and leaves nothing behind', async () => {
    expect((await transfer(cash, 999, '10')).body.error.rule).toBe('INVALID_REFERENCE');
    await ctx.patch(`/api/wallets/${vodafone}`, { status: 'inactive' });
    expect((await transfer(cash, vodafone, '10')).body.error.rule).toBe('INACTIVE_REFERENCE');
    expect(await count(ctx, 'wallet_transfers')).toBe(0);
    expect(await totalMoney()).toBe('6000.00');
  });

  it('is atomic: a failing write changes neither wallet', async () => {
    const { body } = await transfer(cash, instapay, '100');
    await ctx.rawDb.exec(`
      CREATE FUNCTION fail_update() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER trg_fail AFTER UPDATE ON wallet_transfers FOR EACH ROW EXECUTE FUNCTION fail_update();
    `);
    expect((await ctx.patch(`/api/transfers/${body.data.id}`, { amount: '900' })).status).toBe(500);
    expect(await balanceOf(ctx, cash)).toBe('4900.00');
    expect(await balanceOf(ctx, instapay)).toBe('1100.00');
  });

  it('lists with filters, wallet (either side), search and totals', async () => {
    await transfer(cash, instapay, '100', '2026-08-31');
    await transfer(cash, instapay, '200', '2026-09-01', 'شحن');
    await transfer(instapay, vodafone, '300', '2026-09-30');
    const page = (await ctx.get('/api/transfers?year=2026&month=9')).body.data;
    expect(page).toMatchObject({ total: 2, totalAmount: '500.00' });
    expect((await ctx.get(`/api/transfers?walletId=${vodafone}`)).body.data.total).toBe(1);
    expect((await ctx.get(`/api/transfers?walletId=${instapay}`)).body.data.total).toBe(3);
    expect((await ctx.get('/api/transfers?search=شحن')).body.data.items[0].amount).toBe('200.00');
    expect((await ctx.get('/api/transfers?from=2026-08-01&to=2026-09-01&sortBy=amount&sortDir=asc')).body.data.items.map((t: { amount: string }) => t.amount)).toEqual([
      '100.00',
      '200.00',
    ]);
  });
});
