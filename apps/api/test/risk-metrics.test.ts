/**
 * EGX upgrade, phase 3: the risk report gains beta (each stock and the portfolio) against EGX30, Sharpe against
 * 91-day treasury bills, the largest one / three holdings, the EGX sector breakdown, and days-to-exit from the volume
 * you enter with prices. Read-only.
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
const day = (i: number) => new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10);

describe('risk measures', () => {
  it('beta, Sharpe, top weights, sectors and days to exit — from recorded data only', async () => {
    const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-05-01', initialCapital: '100000' }))).portfolio.id;
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'التجاري الدولي', symbol: 'COMI', sector: 'بنوك' }))).assetId;
    const b = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'شركة صغيرة', symbol: 'SMLL' }))).assetId;
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-05-31', assetId: a, quantity: '500', unitPrice: '80' }));
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-05-31', assetId: b, quantity: '10000', unitPrice: '2' }));

    // Before any index or bill value: shown with the reason, nothing invented.
    let r = await ok(ctx.get(`/api/investments/portfolios/${p}/intelligence/risk`), 200);
    expect(r.metrics.sharpe.available).toBe(false);
    expect(r.holdings.find((h: { assetId: number }) => h.assetId === a).beta).toEqual({ available: false, reason: 'no_index' });

    // 30 sessions: COMI moves twice as much as the index; SMLL trades thin volume.
    const prices: Record<string, unknown>[] = [];
    const closes: Record<string, unknown>[] = [];
    let idx = 30000;
    let comi = 80;
    for (let i = 0; i < 30; i++) {
      const move = i % 2 ? 0.01 : -0.008;
      idx *= 1 + move;
      comi *= 1 + 2 * move;
      closes.push({ benchmark: 'EGX30', date: day(i), close: idx.toFixed(2) });
      prices.push({ symbol: 'COMI', date: day(i), price: comi.toFixed(2), volume: '2000000' });
      prices.push({ symbol: 'SMLL', date: day(i), price: '2.00', volume: '5000' });
    }
    await ok(ctx.post('/api/investments/prices/bulk', { rows: prices }), 200);
    await ok(ctx.post('/api/investments/benchmarks/closes/bulk', { rows: closes }), 200);
    await ok(ctx.post('/api/investments/reference-rates', { rows: [{ series: 'tbill_91', date: '2026-05-01', value: '25' }] }), 200);

    r = await ok(ctx.get(`/api/investments/portfolios/${p}/intelligence/risk`), 200);
    const comiRow = r.holdings.find((h: { assetId: number }) => h.assetId === a);
    const smllRow = r.holdings.find((h: { assetId: number }) => h.assetId === b);
    expect(comiRow.beta.available).toBe(true);
    expect(Number(comiRow.beta.value.beta)).toBeCloseTo(2, 1);
    expect(Number(comiRow.beta.value.correlation)).toBeGreaterThan(0.99);
    // SMLL never moves: its beta is 0, not missing.
    expect(smllRow.beta).toMatchObject({ available: true, value: { beta: '0.00' } });
    expect(r.metrics.beta.value).not.toBeNull();
    // Weights are shares of the whole portfolio (cash included), as everywhere in the risk report.
    const weights = r.holdings.map((h: { weight: string }) => Number(h.weight)).sort((x: number, y: number) => y - x);
    expect(Number(r.metrics.top1)).toBeCloseTo(weights[0], 1);
    expect(Number(r.metrics.top3)).toBeCloseTo(weights[0] + weights[1], 1);
    expect(r.metrics.sectors.map((s: { code: string | null }) => s.code)).toEqual(expect.arrayContaining(['BANKS', null]));
    // The volume you entered gives days to exit: 20,000 at 10% of ~10,000 a day → ~20 days.
    expect(comiRow.liquidityDays.available).toBe(true);
    expect(smllRow.liquidityDays).toMatchObject({ available: true });
    expect(smllRow.liquidityDays.value).toBeGreaterThan(comiRow.liquidityDays.value);
  });
});
