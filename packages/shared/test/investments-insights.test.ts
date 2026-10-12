import { describe, expect, it } from 'vitest';
import {
  type DividendEntry,
  type PerformancePoint,
  type ReturnStep,
  FinanceDecimal,
  addDays,
  benchmarkDifference,
  benchmarkReturn,
  combineSeries,
  dividendGross,
  dividendReinvestment,
  dividendSummary,
  investmentDividendSchema,
  investmentRebalancePlanSchema,
  investmentScenarioSchema,
  periodReturn,
  rebalance,
  riskFromSteps,
  simulatePortfolio,
} from '../src';

const D0 = '2026-01-01';
const day = (n: number) => addDays(D0, n);
const pt = (n: number, value: string | null, netInvested: string): PerformancePoint => ({ date: day(n), value, netInvested });
const steps = (rs: number[], gap = 1): ReturnStep[] => rs.map((r, i) => ({ from: day(i * gap), date: day((i + 1) * gap), r: new FinanceDecimal(r) }));

describe('dividends', () => {
  const e = (over: Partial<DividendEntry>): DividendEntry => ({
    key: 'r1',
    recordId: 1,
    transactionId: null,
    assetId: 1,
    status: 'received',
    perShare: null,
    quantity: null,
    gross: '100.00',
    fees: '0.00',
    taxes: '10.00',
    net: '90.00',
    exDate: null,
    paymentDate: '2026-03-10',
    notes: null,
    ...over,
  });

  it('gross = per share × shares, rounded half-up to piasters', () => {
    expect(dividendGross('0.125', '3')).toBe('0.38');
    expect(dividendGross('1.5', '100')).toBe('150.00');
  });

  it('summarises received dividends by stock, month and year and keeps pending ones apart', () => {
    const s = dividendSummary([
      e({ key: 'a' }),
      e({ key: 'b', paymentDate: '2026-03-20', gross: '50.00', taxes: '0.00', net: '50.00', assetId: 2 }),
      e({ key: 'c', paymentDate: '2025-12-01' }),
      e({ key: 'd', status: 'expected', net: '500.00', gross: '500.00', taxes: '0.00' }),
      e({ key: 'f', status: 'confirmed', net: '30.00', gross: '30.00', taxes: '0.00', assetId: 2 }),
    ]);
    expect(s.received).toEqual({ gross: '250.00', deductions: '20.00', net: '230.00', count: 3 });
    expect(s.pending.expected).toMatchObject({ net: '500.00', count: 1 });
    expect(s.pending.confirmed).toMatchObject({ net: '30.00', count: 1 });
    expect(s.pending.announced.count).toBe(0);
    expect(s.byMonth).toEqual([
      { month: '2026-03', net: '140.00', count: 2 },
      { month: '2025-12', net: '90.00', count: 1 },
    ]);
    expect(s.byYear.map((y) => [y.year, y.net])).toEqual([
      ['2026', '140.00'],
      ['2025', '90.00'],
    ]);
    expect(s.byStock).toEqual([
      { assetId: 1, received: { gross: '200.00', deductions: '20.00', net: '180.00', count: 2 }, pendingNet: '500.00' },
      { assetId: 2, received: { gross: '50.00', deductions: '0.00', net: '50.00', count: 1 }, pendingNet: '30.00' },
    ]);
  });

  it('validates records: taxes above the gross, an ex-date after payment, sub-piaster totals', () => {
    const base = { assetId: 1, status: 'announced', perShare: '1', quantity: '100', paymentDate: '2026-05-01' };
    expect(investmentDividendSchema.safeParse(base).success).toBe(true);
    expect(investmentDividendSchema.safeParse({ ...base, taxes: '101' }).success).toBe(false);
    expect(investmentDividendSchema.safeParse({ ...base, exDate: '2026-05-02' }).success).toBe(false);
    expect(investmentDividendSchema.safeParse({ ...base, perShare: '0.0001', quantity: '1' }).success).toBe(false);
    expect(investmentDividendSchema.safeParse({ ...base, perShare: '-1' }).success).toBe(false);
    // Empty optional fees / taxes are zero; invalid values are field errors, never an exception.
    expect(investmentDividendSchema.parse({ ...base, fees: '', taxes: null })).toMatchObject({ fees: '0.00', taxes: '0.00' });
    expect(investmentDividendSchema.safeParse({ ...base, fees: 'abc' }).success).toBe(false);
    expect(investmentDividendSchema.safeParse({ ...base, perShare: 'x', quantity: '' }).success).toBe(false);
  });
});

describe('time-weighted return', () => {
  // 20,000 in; +5%; 10,000 more deposited; +1.94%.
  const series = [pt(0, '20000.00', '20000.00'), pt(10, '21000.00', '20000.00'), pt(20, '31000.00', '30000.00'), pt(30, '31600.00', '30000.00')];

  it('chains the steps with deposits removed', () => {
    const all = periodReturn(series, null, day(30));
    expect(all).toMatchObject({ available: true, twr: '7.03', gain: '1600.00', netFlows: '30000.00', startsAtInception: true, observations: 4 });
    const last = periodReturn(series, day(25), day(30));
    expect(last).toMatchObject({ twr: '1.94', baselineDate: day(20), gain: '600.00', netFlows: '0.00' });
  });

  it('a withdrawal is not a loss', () => {
    const r = periodReturn([pt(0, '1000.00', '1000.00'), pt(1, '600.00', '500.00'), pt(2, '660.00', '500.00')], null, day(2));
    // Withdrawn at the end of the day: 1,000 → (600 + 500 withdrawn) = +10%, then 600 → 660 = +10%.
    expect(r.twr).toBe('21.00');
    // Almost everything withdrawn does not inflate the return.
    expect(periodReturn([pt(0, '1000.00', '1000.00'), pt(1, '20.00', '10.00')], null, day(1)).twr).toBe('1.00');
    expect(r.gain).toBe('160.00');
  });

  it('nothing recorded, or nothing after the start: unavailable', () => {
    expect(periodReturn([], null, day(1))).toMatchObject({ available: false, reason: 'no_data' });
    expect(periodReturn([pt(0, null, '100.00')], null, day(1))).toMatchObject({ available: false, reason: 'no_data' });
    expect(periodReturn(series, day(40), day(50))).toMatchObject({ available: false, reason: 'insufficient_data' });
  });

  it('combines portfolios by carrying each value forward', () => {
    const c = combineSeries([
      [pt(0, '100.00', '100.00'), pt(2, '110.00', '100.00')],
      [pt(1, '50.00', '50.00')],
    ]);
    expect(c).toEqual([pt(0, '100.00', '100.00'), pt(1, '150.00', '150.00'), pt(2, '160.00', '150.00')]);
  });
});

describe('benchmark', () => {
  const closes = [
    { date: day(0), close: '1000' },
    { date: day(20), close: '1100' },
  ];
  it('uses the last closes on or before both dates, within a week', () => {
    expect(benchmarkReturn(closes, day(3), day(25))).toMatchObject({ available: true, startDate: day(0), endDate: day(20), percent: '10.00' });
    expect(benchmarkReturn(closes, day(8), day(20))).toMatchObject({ available: false, reason: 'start_missing' });
    expect(benchmarkReturn(closes, day(0), day(28))).toMatchObject({ available: false, reason: 'end_missing' });
    expect(benchmarkReturn([], day(0), day(1))).toMatchObject({ available: false, reason: 'no_data' });
    expect(benchmarkDifference('7.03', '10.00')).toBe('-2.97');
    expect(benchmarkDifference(null, '1')).toBeNull();
  });
});

describe('risk', () => {
  it('volatility: sample standard deviation of daily steps, annualised with √252', () => {
    const r = riskFromSteps(steps(Array.from({ length: 20 }, (_, i) => (i % 2 ? -0.01 : 0.01))), day(0), null, day(20));
    expect(r.volatility).toMatchObject({ available: true, observations: 20, medianGapDays: 1, stepStdev: '1.03', annualized: '16.29' });
  });

  it('volatility is not stated from too few or weekly records', () => {
    expect(riskFromSteps(steps([0.01, 0.02]), day(0), null, day(2)).volatility).toMatchObject({ available: false, reason: 'too_few' });
    expect(riskFromSteps(steps(Array(25).fill(0.01), 7), day(0), null, day(175)).volatility).toMatchObject({ available: false, reason: 'irregular', medianGapDays: 7 });
  });

  it('maximum drawdown with its peak, trough and recovery dates', () => {
    // 1 → 1.1 (peak) → 0.88 (−20%) → 0.99 → 1.1 (recovered) → 1.21.
    const r = riskFromSteps(steps([0.1, -0.2, 0.125, 0.1111111111111111, 0.1]), day(0), null, day(5));
    expect(r.maxDrawdown).toMatchObject({ available: true, percent: '-20.00', peakDate: day(1), troughDate: day(2) });
    expect(r.series.map((s) => s.drawdown)).toEqual(['0.00', '0.00', '-20.00', '-10.00', '0.00', '0.00']);
    const exact = riskFromSteps(steps([0.1, -0.2, 0.25, 0.1]), day(0), null, day(4));
    expect(exact.maxDrawdown).toEqual({ available: true, reason: null, percent: '-20.00', peakDate: day(1), troughDate: day(2), recoveryDate: day(3) });
    const never = riskFromSteps(steps([0.1, -0.2]), day(0), null, day(2));
    expect(never.maxDrawdown).toMatchObject({ percent: '-20.00', recoveryDate: null });
    expect(riskFromSteps([], null, null, day(0)).maxDrawdown).toMatchObject({ available: false, reason: 'too_few' });
  });

  it('monthly returns by step end date', () => {
    const r = riskFromSteps(
      [
        { from: '2026-01-30', date: '2026-01-31', r: new FinanceDecimal('0.1') },
        { from: '2026-01-31', date: '2026-02-02', r: new FinanceDecimal('0.1') },
        { from: '2026-02-02', date: '2026-02-03', r: new FinanceDecimal('-0.1') },
      ],
      '2026-01-30',
      null,
      '2026-02-03',
    );
    expect(r.monthly).toEqual([
      { month: '2026-02', return: '-1.00', since: '2026-01-31', steps: 2 },
      { month: '2026-01', return: '10.00', since: '2026-01-30', steps: 1 },
    ]);
  });
});

describe('what-if simulation', () => {
  const holdings = [
    { assetId: 1, name: 'أ', symbol: 'A', quantity: '100', price: '50.0000', costBasis: '4000.00' },
    { assetId: 2, name: 'ب', symbol: 'B', quantity: '10', price: '200.0000', costBasis: '2500.00' },
    { assetId: 3, name: 'ج', symbol: null, quantity: '5', price: null, costBasis: '500.00' },
  ];
  it('applies a change to all holdings, with per-stock overrides; cash and cost stay; unpriced holdings are left out', () => {
    const r = simulatePortfolio(holdings, '1000.00', { globalPercent: '-10', items: [{ assetId: 2, kind: 'price', value: '250' }] });
    expect(r.current).toEqual({ total: '8000.00', stocks: '7000.00', cash: '1000.00', unrealized: '500.00' });
    expect(r.simulated).toEqual({ total: '8000.00', stocks: '7000.00', cash: '1000.00', unrealized: '500.00' });
    expect(r.rows.map((x) => [x.assetId, x.applied, x.simulatedPrice, x.simulatedValue, x.simulatedUnrealized])).toEqual([
      [1, 'all', '45.0000', '4500.00', '500.00'],
      [2, 'price', '250.0000', '2500.00', '0.00'],
    ]);
    expect(r.excluded).toEqual([{ assetId: 3, name: 'ج', symbol: null }]);
  });

  it('−100% is a price of zero; the change percent is of the current total', () => {
    const r = simulatePortfolio(holdings.slice(0, 1), '0.00', { globalPercent: '-100', items: [] });
    expect(r.simulated.total).toBe('0.00');
    expect(r.changePercent).toBe('-100.00');
    expect(investmentScenarioSchema.safeParse({ name: 'x', globalPercent: '-100.01' }).success).toBe(false);
    expect(investmentScenarioSchema.safeParse({ name: 'x', items: [{ assetId: 1, kind: 'percent', value: '1000.01' }] }).success).toBe(false);
    expect(investmentScenarioSchema.safeParse({ name: 'x', items: [{ assetId: 1, kind: 'price', value: '1' }, { assetId: 1, kind: 'price', value: '2' }] }).success).toBe(false);
  });
});

describe('rebalancing', () => {
  const holdings = [
    { assetId: 1, name: 'أ', symbol: 'A', quantity: '100', price: '70.0000' },
    { assetId: 2, name: 'ب', symbol: 'B', quantity: '10', price: '100.0000' },
    { assetId: 3, name: 'ج', symbol: null, quantity: '0', price: '33.0000' },
    { assetId: 4, name: 'د', symbol: null, quantity: '7', price: null },
  ];
  it('sells the over-weighted, buys the under-weighted in whole shares, and reports the cash after', () => {
    // Total 7,000 + 1,000 + cash 2,000 = 10,000.
    const r = rebalance(holdings, '2000.00', { targets: [{ assetId: 1, percent: '50' }, { assetId: 2, percent: '20' }, { assetId: 3, percent: '20' }], cashPercent: '10', remainderToCash: false, wholeShares: true });
    expect(r).toMatchObject({ available: true, total: '10000.00', targetsTotal: '100.00' });
    const by = (id: number | null) => r.rows.find((x) => x.assetId === id)!;
    expect(by(1)).toMatchObject({ status: 'over', action: 'sell', shares: '28', tradeValue: '1960.00', diffValue: '-2000.00' });
    expect(by(2)).toMatchObject({ status: 'under', action: 'buy', shares: '10', tradeValue: '1000.00' });
    // 2,000 ÷ 33 = 60.6 → 60 whole shares.
    expect(by(3)).toMatchObject({ status: 'under', action: 'buy', shares: '60', tradeValue: '1980.00' });
    expect(by(null)).toMatchObject({ kind: 'cash', targetWeight: '10.00', currentWeight: '20.00' });
    expect(r).toMatchObject({ buys: '2980.00', sells: '1960.00', cashAfter: '980.00', shortfall: null, excluded: [{ assetId: 4, name: 'د', symbol: null }] });
  });

  it('never sells more than held; flags a cash shortfall; needs targets that add up to 100%', () => {
    const r = rebalance(holdings, '0.00', { targets: [{ assetId: 2, percent: '100' }], cashPercent: null, remainderToCash: true, wholeShares: false });
    expect(r.rows.find((x) => x.assetId === 1)).toMatchObject({ targetWeight: null, action: 'sell', shares: '100.0000' });
    expect(r.untargeted).toBe(1);
    const short = rebalance([{ assetId: 1, name: 'أ', symbol: null, quantity: '1', price: '99.9900' }, { assetId: 2, name: 'ب', symbol: null, quantity: '0', price: '50.0000' }], '0.00', {
      targets: [{ assetId: 2, percent: '100' }],
      cashPercent: '0',
      remainderToCash: false,
      wholeShares: true,
    });
    // Selling the 1 share raises 99.99; two shares of ب cost 100.
    expect(short.rows.find((x) => x.assetId === 2)).toMatchObject({ action: 'buy', shares: '1' });
    expect(rebalance(holdings, '0.00', { targets: [{ assetId: 1, percent: '60' }], cashPercent: null, remainderToCash: false, wholeShares: true })).toMatchObject({ available: false, reason: 'not_100' });
    expect(investmentRebalancePlanSchema.safeParse({ targets: [{ assetId: 1, percent: '60' }], cashPercent: '41' }).success).toBe(false);
    expect(investmentRebalancePlanSchema.safeParse({ targets: [{ assetId: 1, percent: '60' }, { assetId: 1, percent: '1' }] }).success).toBe(false);
    expect(investmentRebalancePlanSchema.safeParse({ targets: [{ assetId: 1, percent: 'abc' }], cashPercent: '1e5' }).success).toBe(false);
  });
});

describe('dividend reinvestment', () => {
  const prices = [
    { price: '60', date: day(0), source: 'manual' as const, dataType: 'manual' as const, provider: null, retrievedAt: null },
    { price: '66', date: day(40), source: 'manual' as const, dataType: 'manual' as const, provider: null, retrievedAt: null },
  ];
  it('buys whole shares with each dividend and the extra shares earn the same net per share', () => {
    const r = dividendReinvestment({
      dividends: [
        { transactionId: 1, date: day(2), net: '300.00', eligibleQuantity: '100' },
        { transactionId: 2, date: day(45), net: '200.00', eligibleQuantity: '100' },
      ],
      prices,
      quantityAtEnd: '100',
      endPrice: { price: '66', date: day(40) },
      wholeShares: true,
    });
    expect(r.reinvested).toMatchObject({ extraShares: '8', cash: '12.00', dividends: '510.00', value: '7140.00' });
    expect(r.retained).toMatchObject({ dividends: '500.00', value: '7100.00' });
    expect(r.difference).toBe('40.00');
  });

  it('a dividend without a recent price is kept as cash; no dividends or no end price: unavailable', () => {
    const r = dividendReinvestment({
      dividends: [{ transactionId: 1, date: day(20), net: '300.00', eligibleQuantity: null }],
      prices,
      quantityAtEnd: '100',
      endPrice: { price: '66', date: day(40) },
      wholeShares: true,
    });
    expect(r.events[0]).toMatchObject({ skipped: 'no_price', cashLeft: '300.00', perShareKnown: false });
    expect(r.difference).toBe('0.00');
    expect(dividendReinvestment({ dividends: [], prices, quantityAtEnd: '1', endPrice: null, wholeShares: true })).toMatchObject({ available: false, reason: 'no_dividends' });
    expect(dividendReinvestment({ dividends: [{ transactionId: 1, date: day(2), net: '1.00', eligibleQuantity: '1' }], prices, quantityAtEnd: '1', endPrice: null, wholeShares: true })).toMatchObject({
      available: false,
      reason: 'no_end_price',
    });
  });
});
