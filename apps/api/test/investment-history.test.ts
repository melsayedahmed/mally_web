/**
 * Edit history of investment records (the portfolio page's "سجل التعديلات"):
 * every change to a transaction or a manual price is listed newest first,
 * and another account can never read it.
 */
import { todayIn } from '@pfm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
let portfolio: number;
let priceId: number;
let depositId: number;
const TODAY = todayIn('Africa/Cairo');

beforeAll(async () => {
  ctx = await createTestContext();
  const p = (await ctx.post('/api/investments/portfolios', { name: 'محفظة', initialCapital: '10000', initialDate: TODAY })).body.data;
  portfolio = p.portfolio.id;
  depositId = p.transactions[0].id;
  const asset = (await ctx.post(`/api/investments/portfolios/${portfolio}/assets`, { name: 'سهم', symbol: 'HSTQ' })).body.data.assetId;
  const priced = (await ctx.put(`/api/investments/assets/${asset}/price`, { price: '10', priceDate: TODAY })).body.data;
  priceId = priced.prices[0].id;
  expect((await ctx.put(`/api/investments/prices/${priceId}`, { price: '12.5', priceDate: TODAY, note: 'تصحيح' })).status).toBe(200);
  expect((await ctx.put(`/api/investments/transactions/${depositId}/notes`, { notes: 'ملاحظة جديدة' })).status).toBe(200);
});
afterAll(() => ctx.close());

describe('investment edit history', () => {
  it('lists every change, newest first, with the old and new values', async () => {
    const prices = (await ctx.get(`/api/investments/prices/${priceId}/history`)).body.data;
    // The audit log records changes (updates and deletions); the original values appear as the first change's old data.
    expect(prices.map((c: { action: string }) => c.action)).toEqual(['UPDATE']);
    expect(Number(prices[0].oldData.price)).toBe(10);
    expect(Number(prices[0].newData.price)).toBe(12.5);
    expect(prices[0].newData.note).toBe('تصحيح');
    const tx = (await ctx.get(`/api/investments/transactions/${depositId}/history`)).body.data;
    expect(tx[0]).toMatchObject({ action: 'UPDATE', newData: { notes: 'ملاحظة جديدة' } });
  });

  it("another account gets nothing from someone else's records", async () => {
    const other = await ctx.registerUser('history.other@example.com', testPhone());
    for (const url of [`/api/investments/prices/${priceId}/history`, `/api/investments/transactions/${depositId}/history`]) {
      const res = await ctx.request('GET', url, undefined, other.cookie);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    }
  });
});
