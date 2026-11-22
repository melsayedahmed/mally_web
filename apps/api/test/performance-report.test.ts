/**
 * EGX upgrade, phase 2: a portfolio's performance report — time- and money-weighted returns, the indices, treasury
 * bills, inflation and the dollar from values you entered, each stock's part of the gain, and what the costs took.
 * Read-only: nothing is written by the report.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

const ok = async (p: Promise<{ status: number; body: { data: unknown } & Record<string, unknown> }>, status = 201) => {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as Record<string, any>;
};

async function setup() {
  const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2025-06-01', initialCapital: '10000' }))).portfolio.id as number;
  const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'التجاري الدولي', symbol: 'COMI' }))).assetId as number;
  const b = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'فوري', symbol: 'FWRY' }))).assetId as number;
  const tx = (body: Record<string, unknown>) => ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, body));
  await tx({ type: 'buy', tradeDate: '2025-06-02', assetId: a, quantity: '100', unitPrice: '50', fees: '10' });
  await tx({ type: 'buy', tradeDate: '2025-06-02', assetId: b, quantity: '200', unitPrice: '10', fees: '4' });
  await ok(ctx.post('/api/investments/prices/bulk', {
    rows: [
      { symbol: 'COMI', date: '2025-06-02', price: '50' },
      { symbol: 'FWRY', date: '2025-06-02', price: '10' },
      { symbol: 'COMI', date: '2025-12-01', price: '60' },
      { symbol: 'FWRY', date: '2025-12-01', price: '9' },
      { symbol: 'COMI', date: '2026-06-01', price: '66' },
      { symbol: 'FWRY', date: '2026-06-01', price: '12' },
    ],
  }), 200);
  await tx({ type: 'deposit', tradeDate: '2025-12-01', amount: '5000' });
  await tx({ type: 'dividend', tradeDate: '2026-03-01', assetId: a, amount: '150', taxes: '15' });
  await tx({ type: 'sell', tradeDate: '2026-06-01', assetId: b, quantity: '100', unitPrice: '12', fees: '3', taxes: '1' });
  await tx({ type: 'fee', tradeDate: '2026-02-01', amount: '20' });
  return { p, a, b };
}

describe('performance report', () => {
  it('TWR and XIRR; each stock’s gain split into realized, unrealized and dividends; their sum is the portfolio’s gain', async () => {
    const { p, a, b } = await setup();
    const r = await ok(ctx.get(`/api/investments/portfolios/${p}/performance-report?from=2025-06-01&to=2026-06-01`), 200);
    expect(r.twr.available).toBe(true);
    expect(r.mwr.available).toBe(true);
    // A year or more: annualized too.
    expect(r.twr.annual).not.toBeNull();
    const comi = r.contributions.find((x: { assetId: number }) => x.assetId === a);
    const fwry = r.contributions.find((x: { assetId: number }) => x.assetId === b);
    // COMI: 100 × 66 − 5,010 bought + 135 dividends = 1,725.
    expect(comi).toMatchObject({ endValue: '6600.00', bought: '5010.00', dividends: '135.00', gain: '1725.00', realized: '0.00', unrealized: '1590.00' });
    // FWRY: 100 × 12 left + 1,196 sold − 2,004 bought = 392, of which 194 realized (1,196 − 1,002).
    expect(fwry).toMatchObject({ endValue: '1200.00', sold: '1196.00', gain: '392.00', realized: '194.00' });
    // The stocks' gains + the separate fee = the portfolio's gain (cash earns nothing).
    const sum = r.contributions.reduce((s: number, x: { gain: string }) => s + Number(x.gain), 0);
    expect(sum - 20).toBeCloseTo(Number(r.twr.gain), 2);
    // Costs: trade commissions and taxes, the separate fee and the tax withheld from the dividend.
    expect(r.fees).toMatchObject({ tradeFees: '17.00', tradeTaxes: '1.00', otherFees: '20.00', dividendTaxes: '15.00', total: '53.00', traded: '8200.00' });
    expect(Number(r.fees.dragPercent)).toBeGreaterThan(0);
    expect(Number(r.fees.turnoverPercent)).toBeGreaterThan(0);
  });

  it('benchmarks only from values you entered: EGX30, its total return, treasury bills, inflation, the dollar', async () => {
    const { p } = await setup();
    let r = await ok(ctx.get(`/api/investments/portfolios/${p}/performance-report?from=2025-06-01&to=2026-06-01`), 200);
    // Nothing entered yet: shown, not available, never estimated.
    expect(r.benchmarks.find((x: { id: string }) => x.id === 'EGX30').result).toEqual({ available: false, reason: 'no_data' });
    expect(r.benchmarks.find((x: { id: string }) => x.id === 'tbill_91').result).toEqual({ available: false, reason: 'no_data' });
    expect(r.inflation).toEqual({ available: false, reason: 'no_data' });
    expect(r.dollar).toEqual({ available: false, reason: 'no_data' });

    await ok(ctx.post('/api/investments/benchmarks/closes/bulk', {
      rows: [
        { benchmark: 'EGX30', date: '2025-06-01', close: '30000' },
        { benchmark: 'EGX30', date: '2026-06-01', close: '36000' },
        { benchmark: 'EGX30TR', date: '2025-06-01', close: '10000' },
        { benchmark: 'EGX30TR', date: '2026-06-01', close: '12600' },
      ],
    }), 200);
    await ok(ctx.post('/api/investments/reference-rates', {
      rows: [
        { series: 'tbill_91', date: '2025-05-25', value: '26.5' },
        { series: 'cpi_index', date: '2025-06-01', value: '200' },
        { series: 'cpi_index', date: '2026-06-01', value: '230' },
      ],
    }), 200);
    await ok(ctx.post('/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2025-06-01', buyRate: '49.90', sellRate: '50.10', midRate: '50' }));
    await ok(ctx.post('/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2026-06-01', buyRate: '54.90', sellRate: '55.10', midRate: '55' }));

    r = await ok(ctx.get(`/api/investments/portfolios/${p}/performance-report?from=2025-06-01&to=2026-06-01`), 200);
    const egx30 = r.benchmarks.find((x: { id: string }) => x.id === 'EGX30');
    const tr = r.benchmarks.find((x: { id: string }) => x.id === 'EGX30TR');
    expect(egx30.result).toMatchObject({ available: true, percent: '20.00' });
    expect(tr.result).toMatchObject({ available: true, percent: '26.00' });
    expect(Number(tr.difference)).toBeCloseTo(Number(r.twr.percent) - 26, 2);
    expect(r.benchmarks.find((x: { id: string }) => x.id === 'tbill_91').result.available).toBe(true);
    expect(r.inflation).toMatchObject({ available: true, percent: '15.00', method: 'cpi' });
    expect(Number(r.real)).toBeCloseTo(((1 + Number(r.twr.percent) / 100) / 1.15 - 1) * 100, 1);
    expect(r.dollar).toMatchObject({ available: true, poundChange: '-9.09', rateFrom: '50.000000', rateTo: '55.000000' });
  });

  it('reference values: all or nothing, never in the future, removable; another user never sees them', async () => {
    expect((await ctx.post('/api/investments/reference-rates', { rows: [{ series: 'tbill_91', date: '2099-01-01', value: '20' }] })).status).toBe(422);
    expect((await ctx.post('/api/investments/reference-rates', { rows: [{ series: 'nope', date: '2026-01-01', value: '20' }] })).status).toBe(400);
    await ok(ctx.post('/api/investments/reference-rates', { rows: [{ series: 'inflation_yoy', date: '2026-10-01', value: '12.5' }] }), 200);
    const view = await ok(ctx.get('/api/investments/reference-rates'), 200);
    expect(view.series.find((s: { id: string }) => s.id === 'inflation_yoy').points).toEqual([{ date: '2026-10-01', value: '12.500000' }]);
    const other = await ctx.registerUser('perf-other@example.com', '01099990001');
    const theirs = await ctx.request('GET', '/api/investments/reference-rates', undefined, other.cookie);
    expect(theirs.body.data.series.find((s: { id: string }) => s.id === 'inflation_yoy').points).toEqual([]);
    expect((await ctx.del('/api/investments/reference-rates/inflation_yoy/2026-10-01')).status).toBe(200);
    expect((await ctx.del('/api/investments/reference-rates/inflation_yoy/2026-10-01')).status).toBe(404);
  });
});
