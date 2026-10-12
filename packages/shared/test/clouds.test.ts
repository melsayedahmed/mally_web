import { describe, expect, it } from 'vitest';
import { FinanceDecimal, addDays, cloudApy, cloudCreateSchema, cloudProjection, cloudTransactionSchema, compoundBalance, dailyRateFromApy, replayCloud } from '../src';

const D = (v: string | number) => new FinanceDecimal(v);
const r2 = (v: FinanceDecimal) => v.toDecimalPlaces(2).toFixed(2);

describe('APY → daily rate', () => {
  it('(1 + APY)^(1/365) − 1; 365 days of compounding give exactly the APY', () => {
    const r = D(dailyRateFromApy('18'));
    expect(r.times(100).toDecimalPlaces(8).toFixed(8)).toBe('0.04535670');
    expect(r.plus(1).pow(365).minus(1).times(100).toDecimalPlaces(20).toFixed(4)).toBe('18.0000');
    expect(dailyRateFromApy('0')).toBe('0');
    expect(r2(compoundBalance('10000', '18', 365))).toBe('11800.00');
  });

  it('principal × (1 + r)^d for d days', () => {
    expect(r2(compoundBalance('1000', '20', 30))).toBe('1015.10');
    expect(compoundBalance('1000', '20', 0).toFixed(2)).toBe('1000.00');
  });
});

describe('projections', () => {
  it('daily, 30-day and calendar month with the real month length (31, 30, 28, leap 29)', () => {
    const p = cloudProjection('10000', '18', '2026-01-15');
    expect(p).toMatchObject({ apy: '18.00', dailyRatePercent: '0.04535670', daily: '4.54', monthDays: 31, daysLeftInMonth: 17 });
    expect(p.thirtyDay).toBe(r2(compoundBalance('10000', '18', 30).minus(10000)));
    expect(p.month).toBe(r2(compoundBalance('10000', '18', 31).minus(10000)));
    expect(p.endOfMonthBalance).toBe(r2(compoundBalance('10000', '18', 17)));
    expect(cloudProjection('10000', '18', '2026-04-01').monthDays).toBe(30);
    expect(cloudProjection('10000', '18', '2026-02-10').monthDays).toBe(28);
    const leap = cloudProjection('10000', '18', '2028-02-10');
    expect(leap.monthDays).toBe(29);
    expect(leap.month).toBe(r2(compoundBalance('10000', '18', 29).minus(10000)));
    expect(cloudProjection('0', '18', '2026-01-01')).toMatchObject({ daily: '0.00', month: '0.00', endOfMonthBalance: '0.00' });
  });
});

describe('replay', () => {
  const rates = [{ effectiveFrom: '2026-01-01', apy: '18' }];

  it('one deposit: P × (1 + r)^d after d completed days; each day accrues once', () => {
    const r = replayCloud({ transactions: [{ id: 1, type: 'deposit', date: '2026-01-01', amount: '10000' }], rates, mode: 'simulated', asOf: '2026-01-31' });
    expect(r.balance).toBe(r2(compoundBalance('10000', '18', 30)));
    expect(r.accrualDays).toBe(30);
    expect(r.simulatedAccrued).toBe(D(r.balance).minus(10000).toFixed(2));
    expect(r).toMatchObject({ deposited: '10000.00', netContributions: '10000.00', recordedReturns: '0.00', violations: [] });
    // A full leap year: 366 accrual days.
    const leap = replayCloud({ transactions: [{ id: 1, type: 'deposit', date: '2028-01-01', amount: '1000' }], rates: [{ effectiveFrom: '2028-01-01', apy: '10' }], mode: 'simulated', asOf: '2029-01-01' });
    expect(leap.accrualDays).toBe(366);
    expect(leap.balance).toBe(r2(compoundBalance('1000', '10', 366)));
  });

  it('a later deposit earns only from its date; withdrawn money stops earning', () => {
    const r = replayCloud({
      transactions: [
        { id: 1, type: 'deposit', date: '2026-01-01', amount: '1000' },
        { id: 2, type: 'deposit', date: '2026-01-11', amount: '500' },
        { id: 3, type: 'withdrawal', date: '2026-01-21', amount: '700' },
      ],
      rates,
      mode: 'simulated',
      asOf: '2026-01-31',
    });
    const g = D(dailyRateFromApy('18')).plus(1).pow(10);
    expect(r.balance).toBe(r2(D(1000).times(g).plus(500).times(g).minus(700).times(g)));
    expect(r).toMatchObject({ deposited: '1500.00', withdrawn: '700.00', netContributions: '800.00' });
    // Deposit and withdraw everything the same day: nothing earned.
    const flat = replayCloud({
      transactions: [
        { id: 1, type: 'deposit', date: '2026-01-01', amount: '1000' },
        { id: 2, type: 'withdrawal', date: '2026-01-01', amount: '1000' },
      ],
      rates,
      mode: 'simulated',
      asOf: '2026-02-01',
    });
    expect(flat).toMatchObject({ balance: '0.00', simulatedAccrued: '0.00' });
  });

  it('a rate change applies from its date only; the days before keep the old rate', () => {
    const tx = [{ id: 1, type: 'deposit' as const, date: '2026-01-01', amount: '1000' }];
    const before = replayCloud({ transactions: tx, rates, mode: 'simulated', asOf: '2026-01-11' });
    const changed = [...rates, { effectiveFrom: '2026-01-11', apy: '12' }];
    expect(replayCloud({ transactions: tx, rates: changed, mode: 'simulated', asOf: '2026-01-11' }).balance).toBe(before.balance);
    const after = replayCloud({ transactions: tx, rates: changed, mode: 'simulated', asOf: '2026-01-21' });
    const expected = D(1000).times(D(dailyRateFromApy('18')).plus(1).pow(10)).times(D(dailyRateFromApy('12')).plus(1).pow(10));
    expect(after.balance).toBe(r2(expected));
    expect(after.currentApy).toBe('12');
  });

  it('recorded mode: no simulation in the balance; recorded returns count once; reversed entries ignored', () => {
    const r = replayCloud({
      transactions: [
        { id: 1, type: 'deposit', date: '2026-01-01', amount: '1000' },
        { id: 2, type: 'return', date: '2026-01-31', amount: '14.50' },
        { id: 3, type: 'return', date: '2026-01-15', amount: '1', reversedAt: '2026-01-16' },
      ],
      rates,
      mode: 'recorded',
      asOf: '2026-02-05',
    });
    expect(r).toMatchObject({ balance: '1014.50', simulatedAccrued: '0.00', recordedReturns: '14.50' });
  });

  it('a withdrawal above the balance of its day is a violation; the simulated balance may be withdrawn in full', () => {
    const r = replayCloud({
      transactions: [
        { id: 1, type: 'deposit', date: '2026-01-01', amount: '100' },
        { id: 2, type: 'withdrawal', date: '2026-01-02', amount: '100.01' },
      ],
      rates: [{ effectiveFrom: '2026-01-01', apy: '0' }],
      mode: 'simulated',
      asOf: '2026-01-05',
    });
    expect(r.violations).toEqual([{ transactionId: 2, date: '2026-01-02', available: '100.00' }]);
    const ok = replayCloud({
      transactions: [
        { id: 1, type: 'deposit', date: '2026-01-01', amount: '1000' },
        { id: 2, type: 'withdrawal', date: '2026-01-31', amount: r2(compoundBalance('1000', '18', 30)) },
      ],
      rates,
      mode: 'simulated',
      asOf: addDays('2026-01-31', 3),
    });
    expect(ok).toMatchObject({ violations: [], balance: '0.00' });
  });
});

describe('validation', () => {
  it('APY 0–100 with up to 4 decimals; positive amounts; a return is never wallet-linked', () => {
    expect(cloudApy.parse('18.5')).toBe('18.5000');
    expect(cloudApy.parse(0)).toBe('0.0000');
    for (const bad of ['-1', '100.01', 'abc', '1.23456', '', '1e2']) expect(cloudApy.safeParse(bad).success, bad).toBe(false);
    expect(cloudCreateSchema.safeParse({ portfolioId: 1, name: 'طوارئ', apy: '18', startDate: '2026-01-01', startingBalance: '-5' }).success).toBe(false);
    expect(cloudCreateSchema.parse({ portfolioId: 1, name: 'طوارئ', apy: '18', startDate: '2026-01-01' })).toMatchObject({ startingBalance: null, displayMode: 'daily', returnMode: 'simulated', icon: 'cloud' });
    expect(cloudTransactionSchema.safeParse({ type: 'deposit', amount: '0', date: '2026-01-01' }).success).toBe(false);
    expect(cloudTransactionSchema.safeParse({ type: 'return', amount: '5', date: '2026-01-01', walletId: 3 }).success).toBe(false);
  });
});
