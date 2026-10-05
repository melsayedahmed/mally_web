import { describe, expect, it } from 'vitest';
import {
  FinancialRuleError,
  computeGoldHoldings,
  generateReturnSchedule,
  goldDealValue,
  periodicReturn,
  pureGoldEquivalent,
  summarizeCertificate,
  valueGoldHoldings,
} from '../src';

describe('gold', () => {
  it('values a deal exactly', () => {
    // 10.125 g × (3500.50 + 150.00) = 36961.3125 -> 36961.31
    expect(goldDealValue('10.125', '3500.50', '150.00')).toBe('36961.31');
    // 10.125 g × 3500.20 = 35439.525 -> half-up 35439.53
    expect(goldDealValue('10.125', '3500.20')).toBe('35439.53');
    expect(pureGoldEquivalent('24.000', 21)).toBe('21.000');
    expect(pureGoldEquivalent('10.000', 18)).toBe('7.500');
  });

  it('tracks holdings with weighted-average cost and realised gain', () => {
    const summary = computeGoldHoldings([
      { id: 1, date: '2026-01-10', type: 'buy', karat: 21, weightGrams: '10.000', totalAmount: '30000.00' },
      { id: 2, date: '2026-02-10', type: 'buy', karat: 21, weightGrams: '5.000', totalAmount: '17500.00' },
      { id: 3, date: '2026-03-10', type: 'sell', karat: 21, weightGrams: '3.000', totalAmount: '12000.00' },
      { id: 4, date: '2026-03-11', type: 'buy', karat: 24, weightGrams: '1.000', totalAmount: '4000.00' },
    ]);
    const k21 = summary.holdings.find((h) => h.karat === 21)!;
    // avg cost = 47500 / 15 = 3166.666…; cost removed for 3 g = 9500.00
    expect(k21).toEqual({
      karat: 21,
      weightGrams: '12.000',
      costBasis: '38000.00',
      averageCostPerGram: '3166.67',
      realizedGain: '2500.00',
    });
    expect(summary.totalCostBasis).toBe('42000.00');
    expect(summary.totalPureGrams).toBe('11.500'); // 12×21/24 + 1
  });

  it('removes exact remaining cost when fully sold', () => {
    const s = computeGoldHoldings([
      { date: '2026-01-01', type: 'buy', karat: 18, weightGrams: '3.000', totalAmount: '10000.00' },
      { date: '2026-01-02', type: 'sell', karat: 18, weightGrams: '1.000', totalAmount: '3000.00' },
      { date: '2026-01-03', type: 'sell', karat: 18, weightGrams: '2.000', totalAmount: '7000.00' },
    ]);
    expect(s.holdings[0]).toMatchObject({ weightGrams: '0.000', costBasis: '0.00', averageCostPerGram: null });
    expect(s.totalRealizedGain).toBe('0.00');
  });

  it('rejects selling more than held', () => {
    expect(() =>
      computeGoldHoldings([
        { date: '2026-01-01', type: 'buy', karat: 21, weightGrams: '1.000', totalAmount: '3000.00' },
        { date: '2026-01-02', type: 'sell', karat: 21, weightGrams: '1.001', totalAmount: '3000.00' },
      ]),
    ).toThrow(FinancialRuleError);
  });

  it('values holdings at market prices', () => {
    const { holdings } = computeGoldHoldings([
      { date: '2026-01-01', type: 'buy', karat: 21, weightGrams: '10.000', totalAmount: '30000.00' },
      { date: '2026-01-01', type: 'buy', karat: 24, weightGrams: '1.000', totalAmount: '4000.00' },
    ]);
    const v = valueGoldHoldings(holdings, { 21: '3200.00' });
    expect(v.totalMarketValue).toBe('32000.00');
    expect(v.totalUnrealizedGain).toBe('2000.00');
    expect(v.complete).toBe(false);
  });
});

describe('bank certificates', () => {
  const cert = {
    principal: '100000.00',
    annualRatePercent: '27.0000',
    startDate: '2026-01-15',
    maturityDate: '2027-01-15',
    payoutFrequency: 'monthly' as const,
  };

  it('computes monthly return exactly', () => {
    expect(periodicReturn(cert)).toBe('2250.00');
    const schedule = generateReturnSchedule(cert);
    expect(schedule).toHaveLength(12);
    expect(schedule[0]).toEqual({ sequence: 1, dueDate: '2026-02-15', amount: '2250.00' });
    expect(schedule[11]!.dueDate).toBe('2027-01-15');
  });

  it('rounds each payout half-up', () => {
    // 10000 × 19.25% ÷ 12 = 160.416… -> 160.42
    expect(periodicReturn({ ...cert, principal: '10000.00', annualRatePercent: '19.25' })).toBe('160.42');
  });

  it('supports quarterly and at-maturity payouts', () => {
    expect(generateReturnSchedule({ ...cert, payoutFrequency: 'quarterly' }).map((s) => s.amount)).toEqual([
      '6750.00',
      '6750.00',
      '6750.00',
      '6750.00',
    ]);
    const threeYear = { ...cert, maturityDate: '2029-01-15', payoutFrequency: 'at_maturity' as const };
    expect(generateReturnSchedule(threeYear)).toEqual([{ sequence: 1, dueDate: '2029-01-15', amount: '81000.00' }]);
  });

  it('summarises received vs expected returns', () => {
    expect(summarizeCertificate(cert, ['2250.00', '2250.00'])).toEqual({
      termMonths: 12,
      totalExpectedReturn: '27000.00',
      totalReceived: '4500.00',
      remainingExpected: '22500.00',
    });
  });

  it('rejects invalid terms', () => {
    expect(() => generateReturnSchedule({ ...cert, maturityDate: '2026-01-15' })).toThrow(FinancialRuleError);
    expect(() => generateReturnSchedule({ ...cert, maturityDate: '2026-12-20' })).toThrow(FinancialRuleError);
    expect(() =>
      generateReturnSchedule({ ...cert, maturityDate: '2026-08-15', payoutFrequency: 'quarterly' }),
    ).toThrow(FinancialRuleError);
  });
});
