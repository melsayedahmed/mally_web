/**
 * «سعر الذهب اليوم» per karat: every supported karat is saved and returned as
 * its own price (no 24K-only path), one karat's update never touches another,
 * history (other dates) is kept, and gold records / wallets never change.
 */
import { GOLD_KARATS } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(() => ctx.close());

type Price = { date: string; karat: number; buyPricePerGram: string; sellPricePerGram: string; cashbackPerGram: string };
const put = (body: Record<string, unknown>) => ctx.put('/api/gold/prices', body);
const latest = async () => (await ctx.get('/api/gold')).body.data.latestPrices as Price[];
const byKarat = (list: Price[]) => Object.fromEntries(list.map((p) => [p.karat, { date: p.date, buy: p.buyPricePerGram, sell: p.sellPricePerGram, cashback: p.cashbackPerGram }]));
const rows = async () =>
  (await ctx.rawDb.query<{ date: string; karat: number; buy: string; sell: string }>('SELECT date, karat, buy_price_per_gram AS buy, sell_price_per_gram AS sell FROM gold_pricing ORDER BY karat, date')).rows;

describe('market price per karat', () => {
  it('every supported karat (18, 21, 22, 24) is saved and returned as its own price', async () => {
    const prices: Record<number, [string, string]> = { 24: ['7300.00', '7250.00'], 22: ['6700.00', '6650.00'], 21: ['6400.00', '6350.50'], 18: ['5480.25', '5430.00'] };
    for (const k of GOLD_KARATS) {
      const res = await put({ date: '2026-10-17', karat: k, buyPricePerGram: prices[k]![0], sellPricePerGram: prices[k]![1] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // The response is the latest price of every karat, this one included.
      expect(byKarat(res.body.data)[k]).toEqual({ date: '2026-10-17', buy: prices[k]![0], sell: prices[k]![1], cashback: '0.00' });
    }
    expect(byKarat(await latest())).toEqual(
      Object.fromEntries(GOLD_KARATS.map((k) => [k, { date: '2026-10-17', buy: prices[k]![0], sell: prices[k]![1], cashback: '0.00' }])),
    );
    expect(await rows()).toHaveLength(4);
  });

  it("updating one karat changes that karat only — the others keep their prices", async () => {
    await put({ date: '2026-10-17', karat: 24, buyPricePerGram: '7300', sellPricePerGram: '7250' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    await put({ date: '2026-10-17', karat: 18, buyPricePerGram: '5480', sellPricePerGram: '5430' });
    const before = await rows();

    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6450.75', sellPricePerGram: '6399.25', cashbackPerGram: '10' });
    const after = byKarat(await latest());
    expect(after[21]).toEqual({ date: '2026-10-17', buy: '6450.75', sell: '6399.25', cashback: '10.00' });
    expect(after[24]).toEqual({ date: '2026-10-17', buy: '7300.00', sell: '7250.00', cashback: '0.00' });
    expect(after[18]).toEqual({ date: '2026-10-17', buy: '5480.00', sell: '5430.00', cashback: '0.00' });
    const changed = (await rows()).filter((r, i) => r.buy !== before[i]!.buy || r.sell !== before[i]!.sell);
    expect(changed.map((r) => r.karat)).toEqual([21]);
  });

  it('a new day adds a price and keeps the earlier days (history); the latest date is the current price', async () => {
    await put({ date: '2026-10-15', karat: 21, buyPricePerGram: '6300', sellPricePerGram: '6250' });
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    // Correcting an earlier day changes that day only, not the current price.
    await put({ date: '2026-10-15', karat: 21, buyPricePerGram: '6310', sellPricePerGram: '6260' });
    expect((await rows()).map((r) => [r.date, r.buy])).toEqual([
      ['2026-10-15', '6310.00'],
      ['2026-10-17', '6400.00'],
    ]);
    expect(byKarat(await latest())[21]).toMatchObject({ date: '2026-10-17', buy: '6400.00' });
  });

  it('refuses unsupported karats and missing or invalid prices, and saves nothing', async () => {
    const base = { date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' };
    for (const bad of [
      { ...base, karat: 20 },
      { ...base, karat: '21' },
      { ...base, karat: undefined },
      { ...base, buyPricePerGram: '' },
      { ...base, sellPricePerGram: undefined },
      { ...base, buyPricePerGram: '0' },
      { ...base, sellPricePerGram: '-5' },
      { ...base, buyPricePerGram: '6400.123' },
      { ...base, cashbackPerGram: '-1' },
      { ...base, date: '2026-13-01' },
    ]) {
      const res = await put(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await rows()).toEqual([]);
  });

  it('a price update never changes gold purchases, sales, holdings or wallets', async () => {
    const bank = await createWallet(ctx, 'البنك', '100000', '2026-01-01');
    const p = (await ctx.post('/api/gold', { date: '2026-05-01', karat: 21, weightGrams: '10', purchasePrice: '50000', walletId: bank })).body.data;
    await ctx.post('/api/gold/sales', { date: '2026-06-01', sourcePurchaseId: p.id, weightGrams: '2', grossProceeds: '12000', walletId: bank });
    const snapshot = async () => ({
      gold: (await ctx.rawDb.query('SELECT * FROM gold_transactions ORDER BY id')).rows,
      balance: (await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance,
    });
    const before = await snapshot();
    for (const k of GOLD_KARATS) await put({ date: '2026-10-17', karat: k, buyPricePerGram: '6000', sellPricePerGram: '5900' });
    expect(await snapshot()).toEqual(before);
  });

  it("each account's prices are its own", async () => {
    const other = await ctx.registerUser('prices.b@example.com', '01055500001');
    await put({ date: '2026-10-17', karat: 21, buyPricePerGram: '6400', sellPricePerGram: '6350' });
    await ctx.request('PUT', '/api/gold/prices', { date: '2026-10-17', karat: 21, buyPricePerGram: '1', sellPricePerGram: '1' }, other.cookie);
    expect(byKarat(await latest())[21]).toMatchObject({ buy: '6400.00', sell: '6350.00' });
  });
});
