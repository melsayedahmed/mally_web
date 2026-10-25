/**
 * Silver in the shared engine and schemas: a fineness is not a karat, a silver
 * piece is valued only from its own fineness's price, and requests made
 * before silver existed (no metal) still mean gold.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PURITY,
  goldPriceHistoryQuerySchema,
  goldPriceUpsertSchema,
  goldReportQuerySchema,
  goldTransactionCreateSchema,
  goldTransactionUpdateSchema,
  isPurityOf,
  purityLabel,
  silverPieceSaleValue,
  summarizeGoldPortfolio,
} from '../src';

const base = { date: '2026-05-07', weightGrams: '100', purchasePrice: '5000' };

describe('silverPieceSaleValue', () => {
  const prices = [
    { karat: 999, sellPricePerGram: '58.75' },
    { karat: 925, sellPricePerGram: '52.40' },
  ];
  it('weight × the sell price of exactly its fineness, to the piaster', () => {
    expect(silverPieceSaleValue({ karat: 999, weightGrams: '100' }, prices)).toEqual({ saleValue: '5875.00', valueSource: 'market_price' });
    expect(silverPieceSaleValue({ karat: 925, weightGrams: '40.5' }, prices)).toEqual({ saleValue: '2122.20', valueSource: 'market_price' });
    expect(silverPieceSaleValue({ karat: 999, weightGrams: '0.333' }, prices).saleValue).toBe('19.56'); // 19.564… half-up
  });
  it('no price for its fineness → no value (never derived from another fineness or a gold karat)', () => {
    expect(silverPieceSaleValue({ karat: 900, weightGrams: '10' }, prices)).toEqual({ saleValue: null, valueSource: null });
    expect(silverPieceSaleValue({ karat: 999, weightGrams: '10' }, [{ karat: 24, sellPricePerGram: '7250' }])).toEqual({ saleValue: null, valueSource: null });
  });
  it('an unpriced piece counts at cost in the portfolio and stays out of profit', () => {
    const s = summarizeGoldPortfolio(
      [
        { weightGrams: '100', purchasePrice: '5000', goldPricePerGram: null, saleValue: '5875.00' },
        { weightGrams: '10', purchasePrice: '480', goldPricePerGram: null, saleValue: null },
      ],
      '62.50',
    );
    expect(s).toMatchObject({ estimatedCurrentValue: '6355.00', totalProfit: '875.00', unvaluedCount: 1, unpricedCost: '480.00' });
  });
});

describe('purities', () => {
  it('gold karats and silver fineness never overlap', () => {
    for (const k of [18, 21, 22, 24]) expect([isPurityOf('gold', k), isPurityOf('silver', k)]).toEqual([true, false]);
    for (const k of [999, 925, 900, 800]) expect([isPurityOf('gold', k), isPurityOf('silver', k)]).toEqual([false, true]);
    expect(DEFAULT_PURITY).toEqual({ gold: 24, silver: 999 });
    expect([purityLabel('gold', 21), purityLabel('silver', 925)]).toEqual(['عيار 21', 'فضة 925']);
  });
});

describe('schemas', () => {
  it('no metal → gold (24K by default), as every request before silver', () => {
    expect(goldTransactionCreateSchema.parse(base)).toMatchObject({ metal: 'gold', karat: 24 });
    expect(goldTransactionCreateSchema.parse({ ...base, karat: 21 })).toMatchObject({ metal: 'gold', karat: 21 });
  });
  it('silver takes a fineness (999 by default), never a karat; gold never a fineness', () => {
    expect(goldTransactionCreateSchema.parse({ ...base, metal: 'silver' })).toMatchObject({ metal: 'silver', karat: 999 });
    expect(goldTransactionCreateSchema.parse({ ...base, metal: 'silver', karat: 925 })).toMatchObject({ karat: 925 });
    expect(goldTransactionCreateSchema.safeParse({ ...base, metal: 'silver', karat: 24 }).success).toBe(false);
    expect(goldTransactionCreateSchema.safeParse({ ...base, metal: 'gold', karat: 925 }).success).toBe(false);
    expect(goldTransactionCreateSchema.safeParse({ ...base, metal: 'silver', karat: 500 }).success).toBe(false);
    expect(goldTransactionCreateSchema.safeParse({ ...base, metal: 'copper' }).success).toBe(false);
  });
  it('an edit never changes the metal', () => {
    expect(goldTransactionUpdateSchema.parse({ karat: 925, metal: 'gold' })).toEqual({ karat: 925 });
  });
  it('prices, history and the report check the purity against the metal', () => {
    const p = { date: '2026-05-10', buyPricePerGram: '62', sellPricePerGram: '60' };
    expect(goldPriceUpsertSchema.parse({ ...p, metal: 'silver', karat: 999 })).toMatchObject({ metal: 'silver', karat: 999, cashbackPerGram: '0.00' });
    expect(goldPriceUpsertSchema.parse({ ...p, karat: 24 })).toMatchObject({ metal: 'gold' });
    expect(goldPriceUpsertSchema.safeParse({ ...p, metal: 'silver', karat: 21 }).success).toBe(false);
    expect(goldPriceHistoryQuerySchema.parse({ metal: 'silver', karat: '925' })).toEqual({ metal: 'silver', karat: 925 });
    expect(goldPriceHistoryQuerySchema.safeParse({ karat: '999' }).success).toBe(false);
    expect(goldReportQuerySchema.parse({ metal: 'silver', karat: '800' })).toMatchObject({ metal: 'silver', karat: 800 });
    expect(goldReportQuerySchema.safeParse({ karat: '800' }).success).toBe(false);
  });
});
