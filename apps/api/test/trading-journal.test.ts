/**
 * EGX upgrade, phase 6: the trading journal's statistics from your recorded sales (realized results as the realized
 * report computes them), your classification of trades, and "if I had held" against the latest recorded price.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: any }>, status = 201) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};

describe('trading journal', () => {
  it('statistics, classification by setup and exit, and the closed-position review', async () => {
    const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-01-01', initialCapital: '100000' }))).portfolio.id;
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'مدينة مصر', symbol: 'MASR' }))).assetId;
    const b = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'أوراسكوم', symbol: 'ORAS' }))).assetId;
    const tx = (body: Record<string, unknown>) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, body));
    const buyA = await tx({ type: 'buy', tradeDate: '2026-02-01', assetId: a, quantity: '1000', unitPrice: '4' });
    await tx({ type: 'sell', tradeDate: '2026-03-03', assetId: a, quantity: '1000', unitPrice: '5' });
    await tx({ type: 'buy', tradeDate: '2026-02-01', assetId: b, quantity: '100', unitPrice: '300' });
    await tx({ type: 'sell', tradeDate: '2026-04-02', assetId: b, quantity: '100', unitPrice: '270' });
    // Prices after the sales (the closed positions you still price): MASR went on to 7, ORAS fell to 250.
    await ok(ctx.post('/api/investments/prices/bulk', { rows: [{ symbol: 'MASR', date: '2026-11-01', price: '7' }, { symbol: 'ORAS', date: '2026-11-01', price: '250' }] }), 200);

    let j = await ok(ctx.get(`/api/investments/portfolios/${p}/trading-journal`), 200);
    expect(j.overall).toMatchObject({ trades: 2, wins: 1, losses: 1, winRate: '50.0', averageWin: '1000.00', averageLoss: '-3000.00', expectancy: '-1000.00', profitFactor: '0.33' });
    const masr = j.trades.find((x: { assetId: number }) => x.assetId === a);
    const oras = j.trades.find((x: { assetId: number }) => x.assetId === b);
    expect(masr).toMatchObject({ realized: '1000.00', returnPercent: '25.00', holdingDays: 30 });
    expect(masr.ifHeld).toMatchObject({ available: true, changePercent: '40.00', difference: '2000.00', verdict: 'sold_early' });
    expect(oras.ifHeld).toMatchObject({ available: true, verdict: 'good_exit', difference: '-2000.00' });
    expect(j.ifHeldTotal).toMatchObject({ trades: 2, difference: '0.00', soldEarly: 1, goodExits: 1 });

    // Classify: the purchase's setup carries to its sale; the exit reason is the sale's own.
    const sellA = masr.transactionId;
    await ok(ctx.put(`/api/investments/transactions/${buyA.transactionId}/review`, { setup: 'breakout' }), 200);
    await ok(ctx.put(`/api/investments/transactions/${sellA}/review`, { exitReason: 'target', notes: 'وصل للهدف' }), 200);
    j = await ok(ctx.get(`/api/investments/portfolios/${p}/trading-journal`), 200);
    expect(j.trades.find((x: { assetId: number }) => x.assetId === a)).toMatchObject({ setup: 'breakout', exitReason: 'target', notes: 'وصل للهدف' });
    expect(j.bySetup.find((g: { setup: string | null }) => g.setup === 'breakout').stats).toMatchObject({ trades: 1, winRate: '100.0' });
    expect(j.byExit.find((g: { exitReason: string | null }) => g.exitReason === 'target').stats.trades).toBe(1);
    // An empty classification removes it; a bad value is refused; another user cannot classify my trade.
    await ok(ctx.put(`/api/investments/transactions/${sellA}/review`, { exitReason: null, notes: '' }), 200);
    expect((await ctx.put(`/api/investments/transactions/${sellA}/review`, { exitReason: 'nope' })).status).toBe(400);
    const other = await ctx.registerUser('journal-other@example.com', '01099990003');
    expect((await ctx.request('PUT', `/api/investments/transactions/${sellA}/review`, { exitReason: 'stop' }, other.cookie)).status).toBe(404);
    // Recorded transactions are untouched.
    const n = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_transactions');
    expect(n.rows[0]!.n).toBe(5);
  });
});
