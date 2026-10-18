/**
 * Savings clouds end to end — illustrative data only (round numbers, rates
 * the test sets itself; no provider rate is assumed): creation with a
 * starting balance, estimates from the configured APY, deposits and
 * withdrawals on different dates, rate changes from a date on, recorded
 * returns (one per day), wallet independence and explicit wallet links,
 * portfolio figures unchanged, archive / delete rules, isolation.
 */
import { addDays, compoundBalance, dailyRateFromApy, FinanceDecimal, today } from '@pfm/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let open: TestContext | null = null;
afterEach(async () => {
  const c = open;
  open = null;
  await c?.close();
});

const d = (days: number) => addDays(today(), -days);
const r2 = (v: FinanceDecimal) => v.toDecimalPlaces(2).toFixed(2);

async function setup(portfolio: Record<string, unknown> = {}) {
  ctx = await createTestContext();
  open = ctx;
  const bank = await createWallet(ctx, 'البنك', '50000.00', '2025-01-01');
  const res = await ctx.post('/api/investments/portfolios', { name: 'محفظة السحابات', initialDate: d(100), initialCapital: '5000', ...portfolio });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { bank, p: res.body.data.portfolio.id as number };
}
const create = async (body: Record<string, unknown>) => {
  const res = await ctx.post('/api/investments/clouds', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.cloud;
};
const move = (id: number, body: Record<string, unknown>) => ctx.post(`/api/investments/clouds/${id}/transactions`, body);
const detail = async (id: number) => (await ctx.get(`/api/investments/clouds/${id}`)).body.data;

describe('clouds', () => {
  it('created with a starting balance and the user\'s APY: compounding from the start date, estimates from the balance; no wallet or stock figure moves', async () => {
    const { bank, p } = await setup();
    const wallet = await balanceOf(ctx, bank);
    const before = (await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures;
    const rid = randomUUID();
    const body = { portfolioId: p, name: 'صندوق الطوارئ', apy: '18', startDate: d(30), startingBalance: '10000', icon: 'shield', displayMode: 'monthly', goalAmount: '20000', requestId: rid };
    const c = await create(body);
    // A retried request returns the same cloud.
    const again = await ctx.post('/api/investments/clouds', body);
    expect(again.status).toBe(200);
    expect(again.body.data.cloudId).toBe(c.cloud.id);

    const expected = r2(compoundBalance('10000', '18', 30));
    expect(c.replay).toMatchObject({ balance: expected, deposited: '10000.00', netContributions: '10000.00', simulatedAccrued: r2(new FinanceDecimal(expected).minus(10000)), recordedReturns: '0.00', accrualDays: 30, currentApy: '18.0000' });
    expect(c.projection.daily).toBe(r2(new FinanceDecimal(expected).times(dailyRateFromApy('18'))));
    expect(c.goalPercent).toBe(r2(new FinanceDecimal(expected).div(200)));
    expect(c.cloud).toMatchObject({ name: 'صندوق الطوارئ', icon: 'shield', displayMode: 'monthly', returnMode: 'simulated', goalAmount: '20000.00', status: 'active' });
    expect(c.rates).toEqual([expect.objectContaining({ effectiveFrom: d(30), apy: '18.0000' })]);
    expect(c.transactions).toEqual([expect.objectContaining({ type: 'deposit', amount: '10000.00', walletId: null })]);

    // Stand-alone: no wallet changes; the stock figures of the portfolio are unchanged (clouds are summed on their own).
    expect(await balanceOf(ctx, bank)).toBe(wallet);
    expect((await ctx.get(`/api/investments/portfolios/${p}`)).body.data.figures).toEqual(before);
    const all = (await ctx.get(`/api/investments/clouds?portfolioId=${p}`)).body.data;
    expect(all.totals).toMatchObject({ count: 1, balance: expected, deposited: '10000.00' });
    // Same name twice in a portfolio: refused.
    expect((await ctx.post('/api/investments/clouds', { portfolioId: p, name: 'صندوق الطوارئ', apy: '10', startDate: d(1) })).status).toBe(409);
  });

  it('deposits and withdrawals on different dates; a withdrawal above the balance of its day is refused and nothing changes', async () => {
    const { p } = await setup();
    const c = await create({ portfolioId: p, name: 'سفر', apy: '20', startDate: d(30), startingBalance: '1000' });
    const id = c.cloud.id;
    expect((await move(id, { type: 'deposit', amount: '500', date: d(20) })).status).toBe(201);
    expect((await move(id, { type: 'withdrawal', amount: '1200', date: d(10) })).status).toBe(201);
    const g = new FinanceDecimal(dailyRateFromApy('20')).plus(1).pow(10);
    const expected = r2(new FinanceDecimal(1000).times(g).plus(500).times(g).minus(1200).times(g));
    let det = await detail(id);
    expect(det.replay).toMatchObject({ balance: expected, deposited: '1500.00', withdrawn: '1200.00', netContributions: '300.00' });

    // More than the balance on its date: refused (also a back-dated one), nothing recorded.
    const n = det.transactions.length;
    const big = await move(id, { type: 'withdrawal', amount: '2000', date: d(5) });
    expect(big.status).toBe(422);
    expect(big.body.error.fields.amount).toBeTruthy();
    expect((await move(id, { type: 'withdrawal', amount: '1000.01', date: d(29) })).status).toBe(422);
    // Before the start, in the future, invalid amounts: refused.
    expect((await move(id, { type: 'deposit', amount: '1', date: d(31) })).status).toBe(422);
    expect((await move(id, { type: 'deposit', amount: '1', date: addDays(today(), 1) })).status).toBe(422);
    for (const amount of ['0', '-5', 'abc', '1.234']) expect((await move(id, { type: 'deposit', amount, date: d(1) })).status, amount).toBe(400);
    det = await detail(id);
    expect(det.transactions).toHaveLength(n);

    // Reversing the deposit the withdrawal relied on: refused; the withdrawal can be reversed.
    const deposit = det.transactions.find((t: any) => t.amount === '500.00');
    expect((await ctx.post(`/api/investments/cloud-transactions/${deposit.id}/reverse`, { reason: 'خطأ' })).status).toBe(422);
    const withdrawal = det.transactions.find((t: any) => t.type === 'withdrawal');
    expect((await ctx.post(`/api/investments/cloud-transactions/${withdrawal.id}/reverse`, { reason: 'خطأ' })).status).toBe(200);
    expect((await ctx.post(`/api/investments/cloud-transactions/${withdrawal.id}/reverse`, { reason: 'خطأ' })).status).toBe(422);
    expect((await detail(id)).replay.withdrawn).toBe('0.00');
  });

  it('a rate change applies from today on; earlier days keep their rate; a past date is refused; the old rate stays in the history', async () => {
    const { p } = await setup();
    const c = await create({ portfolioId: p, name: 'تعليم', apy: '18', startDate: d(10), startingBalance: '1000' });
    const id = c.cloud.id;
    const before = c.replay.balance;
    expect((await ctx.post(`/api/investments/clouds/${id}/rate`, { apy: '12', effectiveFrom: d(3) })).status).toBe(422);
    for (const apy of ['-1', '100.5', 'x']) expect((await ctx.post(`/api/investments/clouds/${id}/rate`, { apy })).status, apy).toBe(400);
    const res = await ctx.post(`/api/investments/clouds/${id}/rate`, { apy: '12' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Completed days are unchanged; today's estimate uses the new rate.
    expect(res.body.data.replay).toMatchObject({ balance: before, currentApy: '12.0000' });
    expect(res.body.data.projection.daily).toBe(r2(new FinanceDecimal(before).times(dailyRateFromApy('12'))));
    expect(res.body.data.rates.map((r: any) => [r.effectiveFrom, r.apy])).toEqual([
      [d(10), '18.0000'],
      [today(), '12.0000'],
    ]);
    // Changed again the same day: the day's rate is replaced and the previous value kept in the history.
    const again = await ctx.post(`/api/investments/clouds/${id}/rate`, { apy: '13' });
    expect(again.body.data.rates).toHaveLength(2);
    expect(again.body.data.history.some((h: any) => h.table === 'investment_cloud_rates' && h.oldData.apy !== undefined)).toBe(true);
  });

  it('recorded mode: actual returns once per day; a simulated cloud refuses recorded returns (no double count)', async () => {
    const { p } = await setup();
    const sim = await create({ portfolioId: p, name: 'محاكاة', apy: '18', startDate: d(10), startingBalance: '1000' });
    expect((await move(sim.cloud.id, { type: 'return', amount: '5', date: d(1) })).status).toBe(422);

    const rec = await create({ portfolioId: p, name: 'فعلي', apy: '18', startDate: d(40), startingBalance: '1000', returnMode: 'recorded' });
    const id = rec.cloud.id;
    expect(rec.replay).toMatchObject({ balance: '1000.00', simulatedAccrued: '0.00' });
    expect(Number(rec.projection.daily)).toBeGreaterThan(0);
    expect((await move(id, { type: 'return', amount: '14.25', date: d(10) })).status).toBe(201);
    const dup = await move(id, { type: 'return', amount: '14.25', date: d(10) });
    expect(dup.status).toBe(409);
    // A retried request is not a second entry.
    const rid = randomUUID();
    expect((await move(id, { type: 'return', amount: '3', date: d(5), requestId: rid })).status).toBe(201);
    expect((await move(id, { type: 'return', amount: '3', date: d(5), requestId: rid })).status).toBe(200);
    const det = await detail(id);
    expect(det.replay).toMatchObject({ balance: '1017.25', recordedReturns: '17.25', simulatedAccrued: '0.00' });
    expect(det.transactions.filter((t: any) => t.type === 'return')).toHaveLength(2);
    // Switching to simulated would count both: refused.
    expect((await ctx.put(`/api/investments/clouds/${id}`, { name: 'فعلي', returnMode: 'simulated' })).status).toBe(422);
  });

  it('wallets: any portfolio may name a wallet on a cloud deposit / withdrawal; it moves once through the explicit link, and reversal gives it back', async () => {
    const { bank, p } = await setup();
    expect((await ctx.post('/api/investments/clouds', { portfolioId: p, name: 'س', apy: '10', startDate: d(1), startingBalance: '100', walletId: bank })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('49900.00');

    const linked = await ctx.post('/api/investments/portfolios', { name: 'مرتبطة', fundingMode: 'linked', initialDate: d(5) });
    const lp = linked.body.data.portfolio.id;
    const c = await create({ portfolioId: lp, name: 'من البنك', apy: '10', startDate: d(5), startingBalance: '2000', walletId: bank });
    expect(await balanceOf(ctx, bank)).toBe('47900.00');
    const res = await move(c.cloud.id, { type: 'withdrawal', amount: '500', date: d(1), walletId: bank });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('48400.00');
    // Without a wallet: inside the cloud only.
    expect((await move(c.cloud.id, { type: 'deposit', amount: '100', date: d(1) })).status).toBe(201);
    expect(await balanceOf(ctx, bank)).toBe('48400.00');
    // The wallet's history shows each move once, as a cloud move.
    const kinds = (await ctx.rawDb.query<{ kind: string; amount: string }>(`SELECT kind, amount::text FROM wallet_movements WHERE wallet_id = $1 AND kind LIKE 'cloud_%' ORDER BY kind, amount`, [bank])).rows;
    expect(kinds).toEqual([
      { kind: 'cloud_funding', amount: '100.00' },
      { kind: 'cloud_funding', amount: '2000.00' },
      { kind: 'cloud_return', amount: '500.00' },
    ]);
    const w = (await detail(c.cloud.id)).transactions.find((t: any) => t.type === 'withdrawal');
    await ctx.post(`/api/investments/cloud-transactions/${w.id}/reverse`, { reason: 'خطأ' });
    expect(await balanceOf(ctx, bank)).toBe('47900.00');
    // Deleting the cloud (or its portfolio) while a wallet move stands: refused.
    expect((await ctx.del(`/api/investments/clouds/${c.cloud.id}`)).status).toBe(422);
    expect((await ctx.del(`/api/investments/portfolios/${lp}`)).status).toBe(422);
    expect(await balanceOf(ctx, bank)).toBe('47900.00');
  });

  it('archive needs an empty cloud; delete removes a stand-alone cloud; edits keep the history', async () => {
    const { p } = await setup();
    const c = await create({ portfolioId: p, name: 'هدية', apy: '0', startDate: d(3), startingBalance: '300' });
    const id = c.cloud.id;
    expect((await ctx.post(`/api/investments/clouds/${id}/status`, { status: 'archived' })).status).toBe(422);
    await move(id, { type: 'withdrawal', amount: '300', date: today() });
    expect((await ctx.post(`/api/investments/clouds/${id}/status`, { status: 'archived' })).status).toBe(200);
    expect((await move(id, { type: 'deposit', amount: '1', date: today() })).status).toBe(422);
    expect((await ctx.post(`/api/investments/clouds/${id}/status`, { status: 'active' })).status).toBe(200);
    const edit = await ctx.put(`/api/investments/clouds/${id}`, { name: 'هدية العيد', description: 'لشراء الهدايا', icon: 'gift', displayMode: 'daily', monthlyTarget: '500', plannedWithdrawalDate: addDays(today(), 20) });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data.cloud).toMatchObject({ name: 'هدية العيد', icon: 'gift', monthlyTarget: '500.00' });
    expect(edit.body.data.history[0].oldData.name).toBe('هدية');
    expect((await ctx.put(`/api/investments/clouds/${id}`, { name: '' })).status).toBe(400);
    expect((await ctx.del(`/api/investments/clouds/${id}`)).status).toBe(204);
    expect((await ctx.get(`/api/investments/clouds/${id}`)).status).toBe(404);
  });

  it('another account cannot see or change a cloud, and cannot create one in this portfolio', async () => {
    const { p } = await setup();
    const c = await create({ portfolioId: p, name: 'خاص', apy: '10', startDate: d(3), startingBalance: '100' });
    const id = c.cloud.id;
    const txId = c.transactions[0].id;
    const other = await ctx.registerUser('other.clouds@example.com', '01055506666');
    const as = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => ctx.request(method, url, body, other.cookie);
    expect((await as('GET', '/api/investments/clouds')).body.data.clouds).toEqual([]);
    expect((await as('GET', `/api/investments/clouds/${id}`)).status).toBe(404);
    expect((await as('PUT', `/api/investments/clouds/${id}`, { name: 'x' })).status).toBe(404);
    expect((await as('POST', `/api/investments/clouds/${id}/rate`, { apy: '50' })).status).toBe(404);
    expect((await as('POST', `/api/investments/clouds/${id}/transactions`, { type: 'withdrawal', amount: '100', date: today() })).status).toBe(404);
    expect((await as('POST', `/api/investments/cloud-transactions/${txId}/reverse`, { reason: 'x' })).status).toBe(404);
    expect((await as('POST', `/api/investments/clouds/${id}/status`, { status: 'archived' })).status).toBe(404);
    expect((await as('DELETE', `/api/investments/clouds/${id}`)).status).toBe(404);
    expect((await as('POST', '/api/investments/clouds', { portfolioId: p, name: 'دخيل', apy: '10', startDate: today() })).status).toBe(404);
    expect((await detail(id)).replay.balance).toBe(c.replay.balance);
    expect((await ctx.request('GET', '/api/investments/clouds', undefined, '')).status).toBe(401);
  });
});
