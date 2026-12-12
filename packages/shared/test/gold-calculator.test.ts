import { describe, expect, it } from 'vitest';
import {
  GOLD_CALCULATOR_SEED,
  calculatorRowTotals,
  exactDecimal,
  goldCalculator,
  goldCalculatorRowSchema,
  goldPurchaseSaleValue,
  quoteFromCalculatorRow,
} from '../src';

/** L2 / L3 the provided table was calculated with. */
const PRICES = { buyPricePerGram: '7251.50', sellPricePerGram: '7308.50' };

/** The nine provided rows (weight, commission, cash back, buy, sell) — written out, not taken from the code. */
const PROVIDED = [
  ['1', '185', '28.5', '7436.5', '7337'],
  ['2.5', '110', '28.5', '18403.75', '18342.5'],
  ['5', '85', '28.5', '36682.5', '36685'],
  ['10', '82', '28.5', '73335', '73370'],
  ['20', '80', '28.5', '146630', '146740'],
  ['31.1', '79', '28.5', '227978.55', '228180.7'],
  ['50', '77', '28.5', '366425', '366850'],
  ['100', '75', '28.5', '732650', '733700'],
  ['116.65', '65', '17', '853469.725', '854519.575'],
];

describe('gold calculator (the workbook calculator sheet)', () => {
  it('the starting rows are the provided weights, commissions and cash backs, exactly', () => {
    expect(GOLD_CALCULATOR_SEED.map((r) => [r.weightGrams, r.commissionPerGram, r.cashbackPerGram])).toEqual(PROVIDED.map((r) => r.slice(0, 3)));
  });

  it('R = (L2 + O) × N and S = (L3 + P) × N reproduce every provided buy and sell price exactly', () => {
    expect(GOLD_CALCULATOR_SEED.map((r) => Object.values(calculatorRowTotals(r, PRICES)))).toEqual(PROVIDED.map((r) => r.slice(3)));
  });

  it('a change of L2 / L3 changes every row (the formulas are copied down)', () => {
    const t = calculatorRowTotals(GOLD_CALCULATOR_SEED[0]!, { buyPricePerGram: '7300.00', sellPricePerGram: '7350.25' });
    expect(t).toEqual({ buyPrice: '7485', sellPrice: '7378.75' }); // (7300 + 185) × 1, (7350.25 + 28.5) × 1
  });

  it('without a gold price there is no buy or sell price (never guessed)', () => {
    expect(calculatorRowTotals(GOLD_CALCULATOR_SEED[0]!, null)).toEqual({ buyPrice: null, sellPrice: null });
  });

  it('the manual calculator and the table give the same amounts (to the piaster)', () => {
    for (const row of GOLD_CALCULATOR_SEED) {
      const q = quoteFromCalculatorRow(row, PRICES);
      const manual = goldCalculator({ weightGrams: row.weightGrams, purchaseGoldPrice: PRICES.buyPricePerGram, commissionPerGram: row.commissionPerGram, saleGoldPrice: PRICES.sellPricePerGram, cashbackPerGram: row.cashbackPerGram });
      expect([manual.purchasePrice, manual.salePrice]).toEqual([q.purchaseAmount, q.saleAmount]);
    }
  });

  it("quotes a row for another weight with the row's commission and cash back", () => {
    const tenGram = GOLD_CALCULATOR_SEED[3]!;
    expect(quoteFromCalculatorRow(tenGram, PRICES, '20')).toMatchObject({ weightGrams: '20.000', purchasePrice: '146670', salePrice: '146740', difference: '70' });
    expect(quoteFromCalculatorRow(GOLD_CALCULATOR_SEED[8]!, PRICES)).toMatchObject({ purchasePrice: '853469.725', salePrice: '854519.575', purchaseAmount: '853469.73', saleAmount: '854519.58' });
    expect(() => quoteFromCalculatorRow(tenGram, PRICES, '0')).toThrow();
  });

  it('exact decimals: trailing zeros dropped, nothing rounded', () => {
    expect(exactDecimal('28.50')).toBe('28.5');
    expect(exactDecimal('7337.0000')).toBe('7337');
    expect(exactDecimal('853469.725')).toBe('853469.725');
  });

  it('validates a row: positive weight (3 decimals), commission and cash back ≥ 0 with up to 4 decimals', () => {
    const ok = goldCalculatorRowSchema.safeParse({ weightGrams: '116.650', commissionPerGram: 65, cashbackPerGram: '17.00' });
    // No karat: a 24K row (as before karats, 0135).
    expect(ok.success && ok.data).toEqual({ weightGrams: '116.65', commissionPerGram: '65', cashbackPerGram: '17', karat: 24 });
    expect(goldCalculatorRowSchema.safeParse({ weightGrams: '5', commissionPerGram: '300', cashbackPerGram: '0', karat: 21 }).data?.karat).toBe(21);
    expect(goldCalculatorRowSchema.safeParse({ weightGrams: '5', commissionPerGram: '300', cashbackPerGram: '0', karat: 20 }).success).toBe(false);
    for (const bad of [{ weightGrams: '0' }, { weightGrams: '-2' }, { weightGrams: '1.2345' }, { commissionPerGram: '-1' }, { cashbackPerGram: '1.23456' }, { commissionPerGram: 'NaN' }, { cashbackPerGram: '' }, { commissionPerGram: '1e2' }]) {
      expect(goldCalculatorRowSchema.safeParse({ weightGrams: '1', commissionPerGram: '1', cashbackPerGram: '1', ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("a purchase's sale value (the workbook's column D)", () => {
  const sources = { calculator: GOLD_CALCULATOR_SEED, prices: PRICES, weightPrices: [{ karat: 24 as const, weightGrams: '8', salePrice: '58000' }, { karat: 21 as const, weightGrams: '5', salePrice: '30000' }] };

  it('is S of the calculator row with exactly its weight — the sell column, not the buy column the formula INDEX($R:$R, …) points at', () => {
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '1' }, sources)).toEqual({ saleValue: '7337.00', valueSource: 'calculator' }); // R would be 7,436.50
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '5.000' }, sources)).toEqual({ saleValue: '36685.00', valueSource: 'calculator' }); // R would be 36,682.50
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '116.65' }, sources)).toEqual({ saleValue: '854519.58', valueSource: 'calculator' }); // 854,519.575 to the piaster
  });

  it('exact weights only: 4.999 g matches nothing; a weight the calculator lacks uses the weight list; other karats use the weight list', () => {
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '4.999' }, sources)).toEqual({ saleValue: null, valueSource: null });
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '8' }, sources)).toEqual({ saleValue: '58000.00', valueSource: 'weight_list' });
    expect(goldPurchaseSaleValue({ karat: 21, weightGrams: '5' }, sources)).toEqual({ saleValue: '30000.00', valueSource: 'weight_list' });
    expect(goldPurchaseSaleValue({ karat: 21, weightGrams: '1' }, sources)).toEqual({ saleValue: null, valueSource: null });
  });

  it('without a gold price the calculator values nothing (the weight list still does)', () => {
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '1' }, { ...sources, prices: null })).toEqual({ saleValue: null, valueSource: null });
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '8' }, { ...sources, prices: null })).toMatchObject({ valueSource: 'weight_list' });
  });
});

describe('a calculator per karat (0135)', () => {
  const rows = [
    { weightGrams: '5', commissionPerGram: '85', cashbackPerGram: '28.5' },
    { weightGrams: '5', commissionPerGram: '300', cashbackPerGram: '10', karat: 21 as const },
  ];
  const p24 = { buyPricePerGram: '7251.50', sellPricePerGram: '7308.50' };
  const p21 = { buyPricePerGram: '6345.00', sellPricePerGram: '6395.00' };

  it('a piece is valued from a row of its own karat at its karat’s price; rows without a karat are 24K', () => {
    const sources = { calculator: rows, prices: null, pricesByKarat: { 24: p24, 21: p21 }, weightPrices: [] };
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '5' }, sources)).toEqual({ saleValue: '36685.00', valueSource: 'calculator' });
    expect(goldPurchaseSaleValue({ karat: 21, weightGrams: '5' }, sources)).toEqual({ saleValue: '32025.00', valueSource: 'calculator' });
    expect(goldPurchaseSaleValue({ karat: 18, weightGrams: '5' }, sources)).toEqual({ saleValue: null, valueSource: null });
    // Without a 21K price: never priced from 24K.
    expect(goldPurchaseSaleValue({ karat: 21, weightGrams: '5' }, { ...sources, pricesByKarat: { 24: p24 } }).saleValue).toBeNull();
  });

  it('callers from before karats (one 24K price) value 24K pieces as before', () => {
    expect(goldPurchaseSaleValue({ karat: 24, weightGrams: '5' }, { calculator: rows, prices: p24, weightPrices: [] }).saleValue).toBe('36685.00');
    expect(goldPurchaseSaleValue({ karat: 21, weightGrams: '5' }, { calculator: rows, prices: p24, weightPrices: [] }).saleValue).toBeNull();
  });
});
