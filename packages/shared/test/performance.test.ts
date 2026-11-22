import { describe, expect, it } from 'vitest';
import { annualize, dollarReturn, inflationOver, moneyWeightedReturn, poundChange, realReturn, xirr, yieldReturn } from '../src';

describe('XIRR', () => {
  it('one year from 1,000 to 1,100 is 10%', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }])!).toBeCloseTo(0.1, 6);
  });

  it('deposits at different times: the rate that brings every flow to zero', () => {
    const flows = [
      { date: '2025-01-01', amount: -1000 },
      { date: '2025-07-01', amount: -1000 },
      { date: '2026-01-01', amount: 2300 },
    ];
    const r = xirr(flows)!;
    const npv = flows.reduce((s, f) => s + f.amount / (1 + r) ** ((Date.parse(f.date) - Date.parse('2025-01-01')) / 86_400_000 / 365), 0);
    expect(Math.abs(npv)).toBeLessThan(1e-6);
    expect(r).toBeGreaterThan(0.15);
  });

  it('no solution when every flow has the same sign', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2025-06-01', amount: -1 }])).toBeNull();
  });
});

describe('money-weighted vs time-weighted', () => {
  it('a deposit just before a fall weighs on your money more than on your choices', () => {
    const series = [
      { date: '2025-01-01', value: '1000.00', netInvested: '1000.00' },
      { date: '2025-07-01', value: '1500.00', netInvested: '1000.00' },
      // 10,000 added at the top, then the market falls 20%.
      { date: '2025-07-02', value: '11500.00', netInvested: '11000.00' },
      { date: '2026-01-01', value: '9200.00', netInvested: '11000.00' },
    ];
    const m = moneyWeightedReturn(series, null, '2026-01-01');
    expect(m.available).toBe(true);
    if (m.available) expect(Number(m.period)).toBeLessThan(0);
  });

  it('not available without values', () => {
    expect(moneyWeightedReturn([], null, '2026-01-01')).toEqual({ available: false, reason: 'no_data' });
  });
});

describe('Egyptian benchmarks', () => {
  it('treasury bills: each day accrues the latest recorded yield; a yield must exist at the start', () => {
    const r = yieldReturn([{ date: '2025-01-01', value: '27' }], '2025-01-01', '2026-01-01');
    expect(r.available).toBe(true);
    if (r.available) expect(Number(r.percent)).toBeCloseTo(30.98, 1);
    expect(yieldReturn([{ date: '2025-03-01', value: '27' }], '2025-01-01', '2026-01-01')).toEqual({ available: false, reason: 'starts_after' });
    // A rate change halfway: 20% then 30% for half a year each.
    const two = yieldReturn(
      [
        { date: '2025-01-01', value: '20' },
        { date: '2025-07-02', value: '30' },
      ],
      '2025-01-01',
      '2026-01-01',
    );
    if (two.available) expect(Number(two.percent)).toBeGreaterThan(25);
  });

  it('inflation from the CPI when recorded at both ends, else approximated from the annual rate', () => {
    const cpi = [
      { date: '2025-01-01', value: '100' },
      { date: '2026-01-01', value: '125' },
    ];
    expect(inflationOver(cpi, [], '2025-01-01', '2026-01-01')).toMatchObject({ available: true, percent: '25.00', method: 'cpi' });
    const approx = inflationOver([], [{ date: '2024-12-01', value: '12' }], '2025-01-01', '2026-01-01');
    expect(approx).toMatchObject({ available: true, method: 'annual_rate' });
    if (approx.available) expect(Number(approx.percent)).toBeCloseTo(12, 1);
    expect(inflationOver([], [], '2025-01-01', '2026-01-01')).toEqual({ available: false, reason: 'no_data' });
  });

  it('real and dollar returns', () => {
    expect(realReturn('30', '25')).toBe('4.00');
    // +40% in pounds while the dollar went from 30 to 50 pounds: a 16% loss in dollars.
    expect(dollarReturn('40', '30', '50')).toBe('-16.00');
    expect(poundChange('30', '50')).toBe('-40.00');
    expect(annualize('21', 730)).toBe('10.00');
    expect(annualize('5', 0)).toBeNull();
  });
});
