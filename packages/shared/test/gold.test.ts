import { describe, expect, it } from 'vitest';
import {
  FinancialRuleError,
  analyzeGoldPurchase,
  goldCalculator,
  goldTransactionCreateSchema,
  goldWeightPriceUpsertSchema,
  lookupWeightPrice,
  summarizeGoldPortfolio,
} from '../src';

describe('gold purchase analysis', () => {
  const pound = { weightGrams: '8.000', purchasePrice: '28800.00', goldPricePerGram: '3500.00' };

  it('price per gram = purchase price ÷ weight', () => {
    expect(analyzeGoldPurchase(pound, null).pricePerGram).toBe('3600.00');
    expect(analyzeGoldPurchase({ ...pound, weightGrams: '3', purchasePrice: '10000' }, null).pricePerGram).toBe('3333.33');
  });

  it('commission per gram = price per gram − gold price at purchase', () => {
    expect(analyzeGoldPurchase(pound, null).commissionPerGram).toBe('100.00');
  });

  it('commission = commission per gram × weight', () => {
    expect(analyzeGoldPurchase(pound, null).commission).toBe('800.00');
  });

  it('keeps the exact relationship: commission comes from the unrounded per-gram values', () => {
    // 10000 / 3 = 3333.333…; commission = 10000 − 3200 × 3 = 400.00 exactly,
    // not 133.33 × 3 = 399.99 from the rounded display value.
    const a = analyzeGoldPurchase({ weightGrams: '3.000', purchasePrice: '10000.00', goldPricePerGram: '3200.00' }, null);
    expect(a).toMatchObject({ pricePerGram: '3333.33', commissionPerGram: '133.33', commission: '400.00' });
    // Fractional grams.
    const b = analyzeGoldPurchase({ weightGrams: '2.125', purchasePrice: '7650.00', goldPricePerGram: '3400.00' }, null);
    expect(b).toMatchObject({ pricePerGram: '3600.00', commissionPerGram: '200.00', commission: '425.00' });
  });

  it('profit = sale value − purchase price', () => {
    expect(analyzeGoldPurchase(pound, '30400.00')).toMatchObject({ saleValue: '30400.00', profit: '1600.00', profitPercent: '5.56' });
    expect(analyzeGoldPurchase(pound, '27000.00')).toMatchObject({ profit: '-1800.00', profitPercent: '-6.25' });
  });

  it('without a sale value there is no profit', () => {
    expect(analyzeGoldPurchase(pound, null)).toMatchObject({ saleValue: null, profit: null, profitPercent: null });
  });

  it('rejects zero weight and negative purchase price', () => {
    expect(() => analyzeGoldPurchase({ ...pound, weightGrams: '0' }, null)).toThrow(FinancialRuleError);
    expect(() => analyzeGoldPurchase({ ...pound, purchasePrice: '-1' }, null)).toThrow(FinancialRuleError);
    // A zero purchase price is allowed (e.g. a gift); profit % is then undefined.
    expect(analyzeGoldPurchase({ ...pound, purchasePrice: '0' }, '100.00')).toMatchObject({ profit: '100.00', profitPercent: null });
  });
});

describe('gold calculator', () => {
  it('purchase price = (purchase gold price + commission) × weight', () => {
    expect(goldCalculator({ weightGrams: '8', purchaseGoldPrice: '3500', commissionPerGram: '100' }).purchasePrice).toBe('28800.00');
  });

  it('sale price = (sale gold price + cashback) × weight', () => {
    expect(goldCalculator({ weightGrams: '8', saleGoldPrice: '3750', cashbackPerGram: '50' }).salePrice).toBe('30400.00');
  });

  it('rounds once on exact decimals', () => {
    // (3456.78 + 12.34) × 2.125 = 7371.880 → 7371.88
    expect(goldCalculator({ weightGrams: '2.125', purchaseGoldPrice: '3456.78', commissionPerGram: '12.34' }).purchasePrice).toBe('7371.88');
    // (3333.33 + 0) × 0.001 = 3.33333 → 3.33
    expect(goldCalculator({ weightGrams: '0.001', saleGoldPrice: '3333.33' }).salePrice).toBe('3.33');
  });

  it('gives the difference when both sides are known, and leaves unknown sides empty', () => {
    expect(
      goldCalculator({ weightGrams: '8', purchaseGoldPrice: '3500', commissionPerGram: '100', saleGoldPrice: '3750', cashbackPerGram: '50' }),
    ).toEqual({ purchasePrice: '28800.00', salePrice: '30400.00', difference: '1600.00' });
    expect(goldCalculator({ weightGrams: '8', saleGoldPrice: '3750' })).toEqual({ purchasePrice: null, salePrice: '30000.00', difference: null });
  });

  it('rejects zero weight', () => {
    expect(() => goldCalculator({ weightGrams: '0', saleGoldPrice: '1' })).toThrow(FinancialRuleError);
  });
});

describe('weight-price lookup', () => {
  const table = [
    { karat: 24 as const, weightGrams: '8.000', salePrice: '30400.00' },
    { karat: 24 as const, weightGrams: '2.500', salePrice: '9600.00' },
    { karat: 21 as const, weightGrams: '8.000', salePrice: '26600.00' },
  ];

  it('matches by karat and exact weight', () => {
    expect(lookupWeightPrice(24, '8', table)).toBe('30400.00');
    expect(lookupWeightPrice(24, '2.5', table)).toBe('9600.00');
    expect(lookupWeightPrice(21, '8.000', table)).toBe('26600.00');
  });

  it('returns null when the weight is missing — never a fabricated price', () => {
    expect(lookupWeightPrice(24, '8.001', table)).toBeNull();
    expect(lookupWeightPrice(24, '5', table)).toBeNull();
    expect(lookupWeightPrice(18, '8', table)).toBeNull();
    expect(lookupWeightPrice(24, '8', [])).toBeNull();
  });
});

describe('portfolio summary', () => {
  it('totals multiple transactions, counting value and profit only where a price exists', () => {
    const s = summarizeGoldPortfolio(
      [
        { weightGrams: '8.000', purchasePrice: '28800.00', goldPricePerGram: '3500', saleValue: '30400.00' },
        { weightGrams: '8.000', purchasePrice: '29600.00', goldPricePerGram: '3600', saleValue: '30400.00' },
        { weightGrams: '5.000', purchasePrice: '18500.00', goldPricePerGram: '3600', saleValue: null },
      ],
      '3750.00',
    );
    expect(s).toEqual({
      transactionCount: 3,
      totalGrams: '21.000',
      totalInvested: '76900.00',
      averagePricePerGram: '3661.90', // 76900 / 21 = 3661.904…
      estimatedCurrentValue: '79300.00', // priced 60800 + the unpriced piece at its cost 18500
      pricedValue: '60800.00',
      unpricedCost: '18500.00',
      totalProfit: '2400.00', // (30400 − 28800) + (30400 − 29600)
      profitPercent: '4.1096', // 2400 / 58400, 4 decimals
      valuedCount: 2,
      unvaluedCount: 1,
      unvaluedGrams: '5.000',
      currentGoldPrice: '3750.00',
    });
  });

  it('handles an empty portfolio', () => {
    expect(summarizeGoldPortfolio([], null)).toMatchObject({
      transactionCount: 0,
      totalGrams: '0.000',
      totalInvested: '0.00',
      averagePricePerGram: null,
      totalProfit: '0.00',
      profitPercent: null,
      currentGoldPrice: null,
    });
  });
});

describe('gold validation', () => {
  const base = { date: '2026-10-04', weightGrams: '8', purchasePrice: '28800', goldPricePerGram: '3500' };

  it('accepts a valid purchase and defaults to 24K', () => {
    expect(goldTransactionCreateSchema.parse(base)).toMatchObject({ karat: 24, weightGrams: '8', purchasePrice: '28800.00' });
  });

  it('weight > 0 with at most 3 decimals', () => {
    for (const weightGrams of ['0', '0.000', '-1', '1.2345', 'abc']) {
      expect(goldTransactionCreateSchema.safeParse({ ...base, weightGrams }).success, weightGrams).toBe(false);
    }
  });

  it('purchase price ≥ 0 and decimal-safe', () => {
    expect(goldTransactionCreateSchema.safeParse({ ...base, purchasePrice: '0' }).success).toBe(true);
    for (const purchasePrice of ['-0.01', '1.001', '1e5']) {
      expect(goldTransactionCreateSchema.safeParse({ ...base, purchasePrice }).success, purchasePrice).toBe(false);
    }
    expect(goldTransactionCreateSchema.safeParse({ ...base, purchasePrice: 0.1 + 0.2 }).success).toBe(false);
  });

  it('weight prices need a valid weight and price', () => {
    expect(goldWeightPriceUpsertSchema.parse({ weightGrams: '8', salePrice: '30400' })).toMatchObject({ karat: 24, salePrice: '30400.00', label: null });
    expect(goldWeightPriceUpsertSchema.safeParse({ weightGrams: '0', salePrice: '1' }).success).toBe(false);
    expect(goldWeightPriceUpsertSchema.safeParse({ weightGrams: '8', salePrice: '-1' }).success).toBe(false);
  });
});

describe("workbook calculator: today's prices (buy 7,251.50 · sell 7,308.50 · cashback 28.50)", () => {
  const prices = { purchaseGoldPrice: '7251.50', saleGoldPrice: '7308.50', cashbackPerGram: '28.50' };
  it('sale value per piece = (sell + cashback) × weight — 1 g → 7,337 and 5 g → 36,685, as in the weight table', () => {
    expect(goldCalculator({ weightGrams: '1', ...prices })).toMatchObject({ purchasePrice: '7251.50', salePrice: '7337.00' });
    expect(goldCalculator({ weightGrams: '5', ...prices }).salePrice).toBe('36685.00');
  });
  it('works across the table range up to 116.65 g', () => {
    expect(goldCalculator({ weightGrams: '116.65', ...prices })).toMatchObject({ purchasePrice: '845887.48', salePrice: '855861.05' });
  });
  it('the two purchases: 6 g, 41,080 cost, 44,022 value, 2,942 profit (7.1616%)', () => {
    const s = summarizeGoldPortfolio(
      [
        { weightGrams: '1', purchasePrice: '6900', goldPricePerGram: null, saleValue: '7337' },
        { weightGrams: '5', purchasePrice: '34180', goldPricePerGram: null, saleValue: '36685' },
      ],
      '7251.50',
    );
    expect(s).toMatchObject({ totalGrams: '6.000', totalInvested: '41080.00', estimatedCurrentValue: '44022.00', totalProfit: '2942.00', profitPercent: '7.1616', averagePricePerGram: '6846.67' });
    expect(analyzeGoldPurchase({ weightGrams: '5', purchasePrice: '34180', goldPricePerGram: null }, '36685')).toMatchObject({
      pricePerGram: '6836.00',
      commission: null,
      commissionPerGram: null,
      profit: '2505.00',
    });
  });
});
