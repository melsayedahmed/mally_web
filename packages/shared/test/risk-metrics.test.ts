import { describe, expect, it } from 'vitest';
import { beta, portfolioBeta, sectorWeights, sharpeRatio, standardSector, topWeights } from '../src';

const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);

describe('beta', () => {
  // An index moving ±1% on alternate days, and a stock moving twice as much.
  const index = Array.from({ length: 41 }, (_, i) => ({ date: day(i), close: 1000 * (i % 2 ? 1.01 : 1) * 1.001 ** i }));
  const twice = index.map((p, i) => ({ date: p.date, close: i === 0 ? 50 : 0 }));
  for (let i = 1; i < twice.length; i++) twice[i]!.close = twice[i - 1]!.close * (1 + 2 * (index[i]!.close / index[i - 1]!.close - 1));

  it('a stock moving twice as much as the index has a beta of 2 and a correlation of 1', () => {
    const b = beta(twice, index);
    expect(b).toMatchObject({ available: true, value: { beta: '2.00', correlation: '1.00', observations: 40 } });
  });

  it('only days both have a close count; fewer than 20 returns, or no index, is not available', () => {
    expect(beta(twice.slice(0, 15), index)).toEqual({ available: false, reason: 'too_few', have: 14, needed: 20 });
    expect(beta(twice, [])).toEqual({ available: false, reason: 'no_index' });
  });

  it('the portfolio’s beta is weighted over the holdings that have one', () => {
    const b2 = beta(twice, index);
    expect(portfolioBeta([{ weight: 60, beta: b2 }, { weight: 40, beta: { available: false, reason: 'too_few' } }])).toEqual({ beta: '2.00', coverage: '60.0' });
    expect(portfolioBeta([])).toEqual({ beta: null, coverage: '0.0' });
  });
});

describe('Sharpe', () => {
  it('(return − treasury bills) ÷ volatility; never with an assumed risk-free rate', () => {
    expect(sharpeRatio('30', '25', '20', 365)).toEqual({ available: true, value: { sharpe: '0.25', annualReturn: '30', riskFree: '25', volatility: '20' } });
    expect(sharpeRatio('30', null, '20', 365)).toEqual({ available: false, reason: 'no_risk_free' });
    expect(sharpeRatio('30', '25', '20', 30)).toEqual({ available: false, reason: 'too_short' });
  });
});

describe('concentration', () => {
  it('the largest one and three holdings', () => {
    expect(topWeights([10, 40, 5, 25, 20])).toEqual({ top1: '40.0', top3: '85.0' });
    expect(topWeights([])).toEqual({ top1: null, top3: null });
  });

  it('sector names you typed map onto the EGX sectors (Arabic, English, short forms); others stay as typed', () => {
    expect(standardSector('البنوك')).toBe('BANKS');
    expect(standardSector('بنوك')).toBe('BANKS');
    expect(standardSector('Real Estate')).toBe('REALESTATE');
    expect(standardSector('العقارات')).toBe('REALESTATE');
    expect(standardSector('أسمدة')).toBe('BASIC');
    expect(standardSector('مجهول')).toBeNull();
    expect(sectorWeights([
      { sector: 'بنوك', weight: 30 },
      { sector: 'البنوك', weight: 20 },
      { sector: 'تعدين خاص', weight: 10 },
      { sector: null, weight: 5 },
    ])).toEqual([
      { code: 'BANKS', label: null, weight: '50.0', holdings: 2 },
      { code: null, label: 'تعدين خاص', weight: '10.0', holdings: 1 },
      { code: null, label: null, weight: '5.0', holdings: 1 },
    ]);
  });
});
