/**
 * استلام الجمعية: collecting the pot is booked as income of the amount
 * received (under «استلام جمعيات»), which raises the receiving wallet once.
 * It never reduces expenses or budget usage (the contributions stay expenses).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let cash: number;
let bank: number;
let assoc: number;

beforeEach(async () => {
  ctx = await createTestContext();
  cash = await createWallet(ctx, 'خزنة', '20000.00', '2026-01-01');
  bank = await createWallet(ctx, 'حساب', '0.00', '2026-01-01');
  const a = await ctx.post('/api/associations', { name: 'جمعية', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-01-01', myTurnNumber: 9 });
  assoc = a.body.data.id;
  for (let m = 1; m <= 9; m++) await ctx.post(`/api/associations/${assoc}/payments`, { date: `2026-0${m}-01`, walletId: cash });
});
afterEach(() => ctx.close());

const data = async (url: string) => (await ctx.get(url)).body.data;
const balance = async (id: number) => (await data(`/api/wallets/${id}`)).balance.balance as string;
const receive = (amount: string, date = '2026-09-05', walletId = bank) => ctx.post(`/api/associations/${assoc}/payouts`, { date, amount, walletId });

describe('collecting the pot', () => {
  it('increases the wallet and income by the amount received; expenses and budget are unchanged', async () => {
    const before = await data('/api/dashboard/overview?year=2026&month=9');
    const budgetBefore = (await data('/api/budgets?year=2026&month=9')).totals.totalActual;
    const res = await receive('10000');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ receivedAmount: '10000.00', remainingToReceive: '0.00', payoutDate: '2026-09-01' });
    expect(res.body.data.payouts).toHaveLength(1);
    expect(await balance(bank)).toBe('10000.00');
    const after = await data('/api/dashboard/overview?year=2026&month=9');
    expect(Number(after.kpis.monthlyIncome) - Number(before.kpis.monthlyIncome)).toBe(10000);
    expect(after.kpis.monthlyExpenses).toBe(before.kpis.monthlyExpenses);
    expect((await data('/api/budgets?year=2026&month=9')).totals.totalActual).toBe(budgetBefore);
    expect((await data('/api/income?year=2026')).total).toBe(1);
    // Wallet total (and so net worth) rises by the pot.
    expect(Number(after.kpis.totalWalletBalance) - Number(before.kpis.totalWalletBalance)).toBe(10000);
  });

  it('appears in the ledger and wallet statement once, as income named after the association', async () => {
    await ctx.post(`/api/associations/${assoc}/payouts`, { date: '2026-09-05', amount: '10000', walletId: bank, notes: 'قبضت الجمعية' });
    const ledger = await data('/api/ledger?year=2026&month=9');
    expect(ledger.filter((m: { walletId: number }) => m.walletId === bank)).toEqual([expect.objectContaining({ kind: 'income', amount: '10000.00', description: 'استلام جمعية «جمعية» — استلام' })]);
    const st = await data(`/api/wallets/${bank}/statement?year=2026&month=9`);
    expect(st.statement.entries.filter((r: { kind: string }) => r.kind !== 'opening')).toEqual([expect.objectContaining({ kind: 'income', notes: 'قبضت الجمعية' })]);
    const totals = (await data(`/api/wallets/${bank}`)).balance.totals;
    expect([totals.income, totals.association_payout]).toEqual(['10000.00', '0.00']);
  });

  it('allows partial collections (e.g. a «فرد ونصف» share) up to the total contributions', async () => {
    expect((await receive('6000', '2026-09-05')).status).toBe(201);
    const second = await receive('4000', '2026-10-05');
    expect(second.body.data).toMatchObject({ receivedAmount: '10000.00', remainingToReceive: '0.00' });
    const over = await receive('0.01', '2026-10-06');
    expect(over.status).toBe(422);
    expect(over.body.error.fields.amount).toMatch(/أكبر من المتبقي/);
  });

  it('validates date, wallet and amount', async () => {
    expect((await receive('100', '2025-12-31')).status).toBe(422); // before the association started
    expect((await ctx.post(`/api/associations/${assoc}/payouts`, { date: '2026-09-05', amount: '0', walletId: bank })).status).toBe(400);
    expect((await ctx.post(`/api/associations/${assoc}/payouts`, { date: '2026-09-05', amount: '10', walletId: 9999 })).status).toBeGreaterThanOrEqual(404);
    const late = await createWallet(ctx, 'جديدة', '0.00', '2026-10-01');
    expect((await receive('100', '2026-09-05', late)).status).toBe(422); // before the wallet's opening date
    expect((await ctx.post('/api/associations/9999/payouts', { date: '2026-09-05', amount: '10', walletId: bank })).status).toBe(404);
  });

  it('undo removes the wallet movement; deleting the association removes its payouts too', async () => {
    const res = await receive('3000');
    const payoutId = res.body.data.payouts[0].id;
    expect((await ctx.del(`/api/associations/${assoc}/payouts/${payoutId}`)).status).toBe(200);
    expect(await balance(bank)).toBe('0.00');
    await receive('2500');
    expect((await ctx.del(`/api/associations/${assoc}`)).status).toBe(204);
    expect(await balance(bank)).toBe('0.00');
    const { rows } = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM association_payouts');
    expect(rows[0]!.n).toBe(0);
  });

  it('the association total can never be edited below what was already collected', async () => {
    await receive('10000');
    const res = await ctx.patch(`/api/associations/${assoc}`, { installmentsCount: 9 });
    expect(res.status).toBe(422);
    expect(res.body.error.fields.installmentsCount).toBeTruthy();
  });
});
