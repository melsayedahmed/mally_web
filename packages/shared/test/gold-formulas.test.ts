/**
 * Gold formula audit against the owner's workbook (transactions sheet,
 * calculator sheet, summary). Each expected value is worked out by hand from
 * the workbook formula, not from the code.
 */
import { describe, expect, it } from 'vitest';
import { FinancialRuleError, analyzeGoldPurchase, summarizeGoldPortfolio } from '../src';

// The owner's two purchases (workbook rows) and their sale values from the calculator sell column.
const P1 = { weightGrams: '1', purchasePrice: '6900', goldPricePerGram: null };
const P2 = { weightGrams: '5', purchasePrice: '34180', goldPricePerGram: null };

describe('transactions sheet', () => {
  it('E = C / B (price of 1 gram)', () => {
    expect(analyzeGoldPurchase(P1, null).pricePerGram).toBe('6900.00');
    expect(analyzeGoldPurchase(P2, null).pricePerGram).toBe('6836.00'); // 34,180 / 5
    expect(analyzeGoldPurchase({ weightGrams: '0.125', purchasePrice: '900', goldPricePerGram: null }, null).pricePerGram).toBe('7200.00'); // fractional grams
  });

  it('H = E − F and G = (E − F) × B; F is the market gold price per gram when buying', () => {
    // 34,180 / 5 = 6,836; 6,836 − 6,700 = 136 per gram; 136 × 5 = 680
    expect(analyzeGoldPurchase({ ...P2, goldPricePerGram: '6700' }, null)).toMatchObject({ commissionPerGram: '136.00', commission: '680.00' });
    // E is not a whole number of piasters: 9,000.50 / 2.5 = 3,600.20; G = 9,000.50 − 3,550 × 2.5 = 125.50 (from the unrounded E)
    expect(analyzeGoldPurchase({ weightGrams: '2.5', purchasePrice: '9000.50', goldPricePerGram: '3550' }, null)).toMatchObject({ pricePerGram: '3600.20', commissionPerGram: '50.20', commission: '125.50' });
    // 1,000 / 3 = 333.333…; G = 1,000 − 300 × 3 = 100 exactly (H displayed 33.33, but G uses the unrounded value)
    expect(analyzeGoldPurchase({ weightGrams: '3', purchasePrice: '1000', goldPricePerGram: '300' }, null)).toMatchObject({ pricePerGram: '333.33', commissionPerGram: '33.33', commission: '100.00' });
    // F not recorded: G and H are unknown, never guessed
    expect(analyzeGoldPurchase(P1, null)).toMatchObject({ commission: null, commissionPerGram: null });
  });

  it('I = D − C (unrealized: nothing was sold), with its % of C', () => {
    expect(analyzeGoldPurchase(P1, '7337')).toMatchObject({ saleValue: '7337.00', profit: '437.00', profitPercent: '6.33' });
    expect(analyzeGoldPurchase(P2, '36685')).toMatchObject({ saleValue: '36685.00', profit: '2505.00', profitPercent: '7.33' });
    expect(analyzeGoldPurchase({ weightGrams: '1', purchasePrice: '8000', goldPricePerGram: null }, '7337')).toMatchObject({ profit: '-663.00', profitPercent: '-8.29' }); // a loss
    expect(analyzeGoldPurchase(P1, null)).toMatchObject({ saleValue: null, profit: null, profitPercent: null }); // no price
    expect(analyzeGoldPurchase({ weightGrams: '1', purchasePrice: '0', goldPricePerGram: null }, '7337')).toMatchObject({ profit: '7337.00', profitPercent: null }); // ÷ 0 → no %
  });

  it('rejects a zero weight and a negative cost', () => {
    expect(() => analyzeGoldPurchase({ weightGrams: '0', purchasePrice: '1', goldPricePerGram: null }, null)).toThrow(FinancialRuleError);
    expect(() => analyzeGoldPurchase({ weightGrams: '1', purchasePrice: '-1', goldPricePerGram: null }, null)).toThrow(FinancialRuleError);
  });
});

describe('summary', () => {
  it("the owner's example: 41,080 cost, 6 g, 6,846.67 per gram, 44,022 value, 2,942 profit, 7.1616%", () => {
    const s = summarizeGoldPortfolio([{ ...P1, saleValue: '7337.00' }, { ...P2, saleValue: '36685.00' }], null);
    expect(s).toMatchObject({
      totalInvested: '41080.00', // L5 = SUM(C)
      pricedValue: '44022.00', // L6 = SUM(IFERROR(D, 0))
      estimatedCurrentValue: '44022.00', // everything priced: the same
      totalProfit: '2942.00', // L7 = L6 − L5
      profitPercent: '7.1616', // L8 = L7 / L5 = 0.071616… shown ×100 as a percentage
      totalGrams: '6.000', // L10 = SUM(B)
      averagePricePerGram: '6846.67', // L11 = L5 / L10 = 6,846.666…
      unvaluedCount: 0,
    });
  });

  it('a piece without a price: never a zero value, never in the profit (the workbook would show 7,337 and −49,563)', () => {
    const s = summarizeGoldPortfolio([{ ...P1, saleValue: '7337.00' }, { weightGrams: '7', purchasePrice: '50000', goldPricePerGram: null, saleValue: null }], null);
    expect(s).toMatchObject({
      totalInvested: '56900.00',
      totalGrams: '8.000',
      averagePricePerGram: '7112.50', // cost and weight include every piece
      pricedValue: '7337.00',
      unpricedCost: '50000.00',
      estimatedCurrentValue: '57337.00', // priced at sale value + unpriced at cost
      totalProfit: '437.00', // priced pieces only
      profitPercent: '6.3333', // 437 / 6,900 (cost of the priced pieces)
      valuedCount: 1,
      unvaluedCount: 1,
      unvaluedGrams: '7.000',
    });
  });

  it('empty and zero cases: no division by zero', () => {
    expect(summarizeGoldPortfolio([], null)).toMatchObject({ totalInvested: '0.00', totalGrams: '0.000', averagePricePerGram: null, estimatedCurrentValue: '0.00', totalProfit: '0.00', profitPercent: null });
    const free = summarizeGoldPortfolio([{ weightGrams: '1', purchasePrice: '0', goldPricePerGram: null, saleValue: '7337' }], null);
    expect(free).toMatchObject({ averagePricePerGram: '0.00', totalProfit: '7337.00', profitPercent: null });
    const loss = summarizeGoldPortfolio([{ weightGrams: '1', purchasePrice: '8000', goldPricePerGram: null, saleValue: '7337' }], null);
    expect(loss).toMatchObject({ totalProfit: '-663.00', profitPercent: '-8.2875' });
  });
});
