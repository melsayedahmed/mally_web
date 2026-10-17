import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type TestContext, balanceOf, count, createTestContext, createWallet } from './helpers';

let ctx: TestContext;
let wallet: number;

beforeEach(async () => {
  ctx = await createTestContext();
  wallet = await createWallet(ctx, 'Cash', '100000.00', '2026-01-01');
});
afterEach(() => ctx.close());

const buy = (weightGrams: string, purchasePrice: string, goldPricePerGram: string, extra: Record<string, unknown> = {}) =>
  ctx.post('/api/gold', { date: '2026-09-10', weightGrams, purchasePrice, goldPricePerGram, ...extra });
const weightPrice = (weightGrams: string, salePrice: string, karat = 24) => ctx.put('/api/gold/weight-prices', { karat, weightGrams, salePrice });
const overview = async () => (await ctx.get('/api/gold')).body.data;

describe('gold purchases', () => {
  it('stores the inputs and returns every derived figure', async () => {
    const res = await buy('8', '28800', '3500', { description: 'جنيه ذهب' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      karat: 24,
      weightGrams: '8.000',
      purchasePrice: '28800.00',
      goldPricePerGram: '3500.00',
      pricePerGram: '3600.00',
      commissionPerGram: '100.00',
      commission: '800.00',
      saleValue: null,
      profit: null,
    });
  });

  it('values purchases from the weight-price table and computes profit', async () => {
    await buy('8', '28800', '3500');
    await weightPrice('8', '30400');
    const [t] = (await overview()).transactions;
    expect(t).toMatchObject({ saleValue: '30400.00', profit: '1600.00', profitPercent: '5.56' });

    // Updating the weight price revalues immediately.
    await weightPrice('8.000', '28000');
    expect((await overview()).transactions[0]).toMatchObject({ saleValue: '28000.00', profit: '-800.00' });
  });

  it('a missing pricing weight leaves sale value and profit empty', async () => {
    await weightPrice('8', '30400');
    await buy('7.5', '27000', '3500');
    const o = await overview();
    expect(o.transactions[0]).toMatchObject({ saleValue: null, profit: null, profitPercent: null });
    // No price: no sale value or profit for the piece, and the gold's current value counts it at what was paid (never 0).
    expect(o.summary).toMatchObject({ estimatedCurrentValue: '27000.00', pricedValue: '0.00', unpricedCost: '27000.00', totalProfit: '0.00', unvaluedCount: 1, unvaluedGrams: '7.500' });
  });

  it('matches the weight-price karat too', async () => {
    await weightPrice('8', '26600', 21);
    await buy('8', '28800', '3500'); // 24K
    expect((await overview()).transactions[0].saleValue).toBeNull();
  });

  it('summarises multiple transactions', async () => {
    await ctx.put('/api/gold/prices', { date: '2026-09-30', karat: 24, buyPricePerGram: '3750', sellPricePerGram: '3700' });
    await weightPrice('8', '30400');
    await buy('8', '28800', '3500');
    await buy('8', '29600', '3600');
    await buy('6', '18500', '3600'); // 6 g: in neither the calculator nor the weight list
    expect((await overview()).summary).toEqual({
      transactionCount: 3,
      totalGrams: '22.000',
      totalInvested: '76900.00',
      averagePricePerGram: '3495.45', // 76900 / 22 = 3495.4545…
      estimatedCurrentValue: '79300.00', // 60800 priced + 18500 unpriced at cost
      pricedValue: '60800.00',
      unpricedCost: '18500.00',
      totalProfit: '2400.00',
      profitPercent: '4.1096', // 2400 / 58400 (priced pieces' cost); portfolio % has 4 decimals (workbook shows e.g. 7.1616%)
      valuedCount: 2,
      unvaluedCount: 1,
      unvaluedGrams: '6.000',
      currentGoldPrice: '3750.00',
    });
  });

  it('rejects zero weight and negative price', async () => {
    for (const w of ['0', '0.000', '-2']) expect((await buy(w, '100', '3500')).status, w).toBe(400);
    expect((await buy('8', '-1', '3500')).status).toBe(400);
    expect(await count(ctx, 'gold_transactions')).toBe(0);
  });

  it('edits and deletes purchases', async () => {
    const { body } = await buy('8', '28800', '3500');
    const edited = await ctx.patch(`/api/gold/${body.data.id}`, { purchasePrice: '29200', goldPricePerGram: '3600' });
    expect(edited.body.data).toMatchObject({ pricePerGram: '3650.00', commissionPerGram: '50.00', commission: '400.00' });
    expect((await ctx.patch(`/api/gold/${body.data.id}`, { weightGrams: '0' })).status).toBe(400);
    expect((await ctx.del(`/api/gold/${body.data.id}`)).status).toBe(204);
    expect((await overview()).transactions).toEqual([]);
    expect((await ctx.del(`/api/gold/${body.data.id}`)).status).toBe(404);
  });
});

describe('gold is an asset, not consumption', () => {
  it('a purchase paid from a wallet reduces the wallet but is never an expense', async () => {
    await buy('8', '28800', '3500', { walletId: wallet });
    expect(await balanceOf(ctx, wallet)).toBe('71200.00');
    const breakdown = (await ctx.get(`/api/wallets/${wallet}`)).body.data.balance.totals;
    expect(breakdown).toMatchObject({ gold_purchase: '28800.00', expense: '0.00' });
    const d = (await ctx.get('/api/dashboard?year=2026&month=9')).body.data;
    expect(d.cashflow.totalExpenses).toBe('0.00');
    expect(await count(ctx, 'expense_transactions')).toBe(0);
  });

  it('a purchase without a wallet does not touch any balance', async () => {
    await buy('8', '28800', '3500');
    expect(await balanceOf(ctx, wallet)).toBe('100000.00');
  });

  it('validates the wallet when one is given', async () => {
    expect((await buy('8', '1', '1', { walletId: 9999 })).body.error.rule).toBe('INVALID_REFERENCE');
  });
});

describe('weight-price table', () => {
  it('upserts by karat + weight, counts matches and deletes', async () => {
    await buy('8', '28800', '3500');
    await weightPrice('8', '30000');
    const list = (await weightPrice('8.000', '30400')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ karat: 24, weightGrams: '8.000', salePrice: '30400.00', matchedTransactions: 1 });
    expect((await ctx.del(`/api/gold/weight-prices/${list[0].id}`)).body.data).toEqual([]);
    expect((await ctx.del('/api/gold/weight-prices/9999')).status).toBe(404);
  });
});
