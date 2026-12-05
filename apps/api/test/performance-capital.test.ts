/**
 * Item 6 (2026-12): a year that starts from a tiny balance — through the API, recorded like a real portfolio.
 * 150 EGP of stock a year and more ago, +67% on it, then 107,000 EGP added (most of it two months ago) and a −20%
 * move: the time-weighted return is about +35% while the money lost about 19%. The report leads with the return on
 * invested capital, flags the small start, splits the gain, and the portfolio's minimum is configurable.
 */
import { addDays, today } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
afterEach(() => ctx?.close());
const d = (days: number) => addDays(today(), -days);
const ok = async (p: Promise<{ status: number; body: any }>, status = 200) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};

async function setup() {
  ctx = await createTestContext();
  const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'محفظة الأداء', initialDate: d(420) }), 201)).portfolio.id as number;
  const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'سهم TSTP', symbol: 'TSTP' }), 201)).assetId as number;
  const tx = (body: Record<string, unknown>) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, body), 201);
  const price = (value: string, date: string) => ok(ctx.put(`/api/investments/assets/${a}/price`, { price: value, priceDate: date }));
  await tx({ type: 'deposit', tradeDate: d(400), amount: '150' });
  await tx({ type: 'buy', tradeDate: d(400), assetId: a, quantity: '10', unitPrice: '15' });
  await price('15', d(400));
  await price('25', d(300));
  await tx({ type: 'deposit', tradeDate: d(200), amount: '7000' });
  await tx({ type: 'deposit', tradeDate: d(60), amount: '100000' });
  await tx({ type: 'buy', tradeDate: d(60), assetId: a, quantity: '4000', unitPrice: '25' });
  await price('25', d(60));
  await price('20', d(1));
  return { p, a };
}

describe('performance from a tiny starting balance', () => {
  it('the report leads with the return on invested capital, splits the gain, and flags the small start', async () => {
    const { p } = await setup();
    const r = await ok(ctx.get(`/api/investments/portfolios/${p}/performance-report?period=1y`));
    // TWR: ×(25/15) on 150 EGP, then ×(20/25) on 107,250 → +33%: positive while the money lost.
    expect(Number(r.twr.percent)).toBeGreaterThan(30);
    expect(r.capital).toMatchObject({
      startValue: '150.00',
      deposits: '107000.00',
      withdrawals: '0.00',
      endValue: '87200.00',
      gain: '-19950.00',
      peakCapital: '107150.00',
      capitalReturn: '-18.62',
      realized: '0.00',
      unrealized: '-19950.00',
      dividends: '0.00',
      standaloneCosts: '0.00',
      other: '0.00',
    });
    expect(r.twr.smallStart).toMatchObject({ startValue: '150.00', threshold: '10715.00', adjustedBaselineDate: d(60), adjustedTwr: '-18.69' });
    // The money-weighted return agrees with the capital return in sign.
    expect(r.mwr.available).toBe(true);
    expect(Number(r.mwr.period)).toBeLessThan(0);

    // The analysis periods and the investments dashboard carry the same figure.
    const an = await ok(ctx.get(`/api/investments/portfolios/${p}/analysis`));
    const year = an.periods.find((x: any) => x.period === '1y');
    expect(year).toMatchObject({ capitalReturn: '-18.62', peakCapital: '107150.00' });
    expect(Number(year.twr)).toBeGreaterThan(30);
    const dash = await ok(ctx.get('/api/investments/dashboard'));
    expect(dash.performance.find((x: any) => x.period === '1y')).toMatchObject({ capitalReturn: '-18.62' });
  });

  it('the minimum starting value is the portfolio’s setting; history is kept either way', async () => {
    const { p } = await setup();
    const det = await ok(ctx.post(`/api/investments/portfolios/${p}/performance-settings`, { minStart: '200000' }));
    expect(det.portfolio.performanceMinStart).toBe('200000.00');
    const r = await ok(ctx.get(`/api/investments/portfolios/${p}/performance-report?period=1y`));
    // Never reached: flagged, no adjusted figure; the full-period TWR and the capital view are unchanged.
    expect(r.twr.smallStart).toMatchObject({ threshold: '200000.00', adjustedBaselineDate: null, adjustedTwr: null });
    expect(r.capital.capitalReturn).toBe('-18.62');
    expect((await ctx.post(`/api/investments/portfolios/${p}/performance-settings`, { minStart: '-1' })).status).toBe(400);
  });
});
