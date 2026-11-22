/**
 * EGX upgrade, phase 4: a stock's technical chart (bars with the OHLCV you entered, averages, RSI, MACD, relative
 * strength against EGX30, your trades at their adjusted price) and the scanner's technical summary. Read-only.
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
const day = (i: number) => new Date(Date.UTC(2026, 2, 1 + i)).toISOString().slice(0, 10);

describe('technical chart', () => {
  it('candles where OHLC was entered, indicator series, relative strength, trades restated for a later bonus', async () => {
    const p = (await ok(ctx.post('/api/investments/portfolios', { name: 'ثاندر', initialDate: '2026-02-01', initialCapital: '100000' }))).portfolio.id;
    const a = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'مدينة مصر', symbol: 'MASR' }))).assetId;
    const fund = (await ok(ctx.post(`/api/investments/portfolios/${p}/assets`, { name: 'صندوق', assetType: 'fund' }))).assetId;
    await ok(ctx.post(`/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: day(2), assetId: a, quantity: '100', unitPrice: '30' }));
    const rows: Record<string, unknown>[] = [];
    const closes: Record<string, unknown>[] = [];
    for (let i = 0; i < 40; i++) {
      const close = 30 + (i % 5) * 0.2 + i * 0.05;
      rows.push(i < 30 ? { symbol: 'MASR', date: day(i), price: close.toFixed(2), open: (close - 0.1).toFixed(2), high: (close + 0.3).toFixed(2), low: (close - 0.3).toFixed(2), volume: String(1000 + i) } : { symbol: 'MASR', date: day(i), price: close.toFixed(2) });
      closes.push({ benchmark: 'EGX30', date: day(i), close: String(30000 + i * 10) });
    }
    await ok(ctx.post('/api/investments/prices/bulk', { rows }), 200);
    await ok(ctx.post('/api/investments/benchmarks/closes/bulk', { rows: closes }), 200);

    const c = await ok(ctx.get(`/api/investments/assets/${a}/technical`), 200);
    expect(c.bars).toHaveLength(40);
    expect(c.bars[0]).toMatchObject({ open: expect.any(Number), high: expect.any(Number), volume: 1000 });
    // No OHLC entered for the last sessions: no candle invented.
    expect(c.bars[39]).toMatchObject({ open: null, high: null, low: null, volume: null });
    expect(c.sma20[18]).toBeNull();
    expect(typeof c.sma20[19]).toBe('number');
    expect(c.sma200.every((v: number | null) => v === null)).toBe(true);
    expect(c.relativeStrength[0]).toBe(100);
    expect(c.trades).toEqual([{ date: day(2), type: 'buy', quantity: '100.0000', price: 30 }]);
    expect(c.summary.aboveSma200).toBeNull();

    // A bonus of 1 per 2 after the purchase: the trade marker moves to the adjusted price (×2/3) like the bars.
    await ok(ctx.post('/api/investments/corporate-actions', { action: { actionType: 'bonus', assetId: a, exDate: day(35), effectiveDate: day(35), ratioNew: '1', ratioBase: '2', eligibleQuantity: '100' }, apply: true }));
    const after = await ok(ctx.get(`/api/investments/assets/${a}/technical`), 200);
    expect(after.trades[0].price).toBeCloseTo(20, 4);
    expect(after.adjusted).toBe(true);

    // Funds have no chart signals; the scanner gives stocks a technical summary.
    expect((await ok(ctx.get(`/api/investments/assets/${fund}/technical`), 200)).fund).toBe(true);
    const scan = await ok(ctx.get('/api/investments/intelligence/scanner'), 200);
    const masr = scan.stocks.find((s: { assetId: number }) => s.assetId === a);
    expect(masr.technical).toMatchObject({ aboveSma200: null, relativeStrength: expect.objectContaining({ from: expect.any(String) }) });
    expect(scan.stocks.find((s: { assetId: number }) => s.assetId === fund).technical).toBeUndefined();
  });
});
