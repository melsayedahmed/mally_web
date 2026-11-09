/**
 * Wallet balance trend: end-of-day balances over the last 30 days from the
 * opening balance and the recorded movements (the current balance's rules),
 * the change and its percentage (rising, falling, unchanged, zero or
 * negative start), transfers as each wallet's own out / in movement, day
 * boundaries, and the states without enough history. Illustrative data only.
 */
import { describe, expect, it } from 'vitest';
import { type DailyMovementTotal, type WalletTrendInput, WALLET_TREND_DAYS, balanceChangePercent, buildWalletTrend, computeWalletBalance, walletTrendRange } from '../src';

const END = '2026-11-09';
const START = '2026-10-10'; // the day before the first of the 30 days
const base = (over: Partial<WalletTrendInput> = {}): WalletTrendInput => ({
  walletId: 1,
  currency: 'EGP',
  openingBalance: '1000.00',
  openingDate: '2026-01-01',
  baseline: {},
  daily: [],
  end: END,
  ...over,
});
const at = (trend: ReturnType<typeof buildWalletTrend>, date: string) => trend.points.find((p) => p.date === date)?.balance;

describe('the period', () => {
  it('30 days ending today; the start is the end of the day before the first', () => {
    expect(WALLET_TREND_DAYS).toBe(30);
    expect(walletTrendRange(END)).toEqual({ start: START, end: END });
    const t = buildWalletTrend(base());
    expect(t.points).toHaveLength(31);
    expect(t.points[0]!.date).toBe(START);
    expect(t.points.at(-1)!.date).toBe(END);
  });

  it('across a month and a year boundary, by calendar date (no timezone shift)', () => {
    expect(walletTrendRange('2026-01-15')).toEqual({ start: '2025-12-16', end: '2026-01-15' });
    expect(walletTrendRange('2028-03-01')).toEqual({ start: '2028-01-31', end: '2028-03-01' }); // leap year
  });
});

describe('balances and change', () => {
  it('rising: income adds on its own day; the change and percentage', () => {
    const t = buildWalletTrend(base({ daily: [{ date: '2026-10-20', kind: 'income', total: '500.00' }] }));
    expect(at(t, '2026-10-19')).toBe('1000.00');
    expect(at(t, '2026-10-20')).toBe('1500.00');
    expect(t).toMatchObject({ coverage: 'full', startBalance: '1000.00', endBalance: '1500.00', change: '500.00', direction: 'up', percent: '50.00' });
  });

  it('falling, with the movements of earlier days in the starting balance', () => {
    const t = buildWalletTrend(base({ baseline: { income: '2000.00', expense: '500.00' }, daily: [{ date: '2026-11-01', kind: 'expense', total: '750.50' }] }));
    expect(t).toMatchObject({ startBalance: '2500.00', endBalance: '1749.50', change: '-750.50', direction: 'down', percent: '-30.02' });
  });

  it('unchanged: flat line and 0.00%', () => {
    const t = buildWalletTrend(base({ daily: [{ date: '2026-10-15', kind: 'income', total: '100.00' }, { date: '2026-10-15', kind: 'expense', total: '100.00' }] }));
    expect(t).toMatchObject({ direction: 'flat', percent: '0.00', change: '0.00' });
  });

  it('a wallet with no movements: a flat line at its opening balance', () => {
    const t = buildWalletTrend(base({ openingBalance: '250.75' }));
    expect(new Set(t.points.map((p) => p.balance))).toEqual(new Set(['250.75']));
    expect(t).toMatchObject({ coverage: 'full', direction: 'flat', percent: '0.00' });
  });

  it('zero start: the direction shows, the percentage is not invented', () => {
    const t = buildWalletTrend(base({ openingBalance: '0.00', daily: [{ date: '2026-10-25', kind: 'income', total: '300.00' }] }));
    expect(t).toMatchObject({ startBalance: '0.00', endBalance: '300.00', direction: 'up', percent: null });
    expect(buildWalletTrend(base({ openingBalance: '0.00' }))).toMatchObject({ direction: 'flat', percent: null });
  });

  it('negative balances: the sign of the percentage is the direction of the change', () => {
    // −1,000 → −500 is an improvement: +50%
    expect(buildWalletTrend(base({ openingBalance: '-1000.00', daily: [{ date: '2026-10-25', kind: 'income', total: '500.00' }] }))).toMatchObject({ endBalance: '-500.00', direction: 'up', percent: '50.00' });
    // 200 → −100: −150%
    expect(buildWalletTrend(base({ openingBalance: '200.00', daily: [{ date: '2026-10-25', kind: 'expense', total: '300.00' }] }))).toMatchObject({ endBalance: '-100.00', direction: 'down', percent: '-150.00' });
  });

  it('percentage arithmetic: never Infinity or NaN, two decimals', () => {
    expect(balanceChangePercent('0', '5')).toBeNull();
    expect(balanceChangePercent('0', '0')).toBeNull();
    expect(balanceChangePercent('3', '4')).toBe('33.33');
    expect(balanceChangePercent('-3', '-4')).toBe('-33.33');
    expect(balanceChangePercent('0.01', '1000000.00')).toBe('9999999900.00');
  });

  it('every point is the balance computeWalletBalance gives for the totals up to that day', () => {
    const daily: DailyMovementTotal[] = [
      { date: '2026-10-11', kind: 'income', total: '100.00' },
      { date: '2026-10-11', kind: 'gold_purchase', total: '40.00' },
      { date: '2026-10-30', kind: 'loan_repayment_received', total: '25.25' },
      { date: '2026-11-09', kind: 'expense', total: '10.00' },
    ];
    const t = buildWalletTrend(base({ baseline: { income: '50.00' }, daily }));
    const upTo = (date: string) => {
      const totals: Record<string, string> = { income: '50.00' };
      for (const d of daily.filter((x) => x.date <= date)) totals[d.kind] = (Number(totals[d.kind] ?? 0) + Number(d.total)).toFixed(2);
      return computeWalletBalance('1000.00', totals).balance;
    };
    for (const p of t.points) expect(p.balance).toBe(upTo(p.date));
  });
});

describe('day boundaries', () => {
  it('a movement on the start day is in the starting balance; on the last day it counts; later days are not today’s balance', () => {
    const t = buildWalletTrend(
      base({
        baseline: { income: '100.00' }, // the caller's totals up to and including the start day
        daily: [
          { date: START, kind: 'income', total: '999.00' }, // already in the baseline: ignored here
          { date: END, kind: 'expense', total: '50.00' },
          { date: '2026-11-10', kind: 'income', total: '7000.00' }, // dated tomorrow: not part of today's end of day
        ],
      }),
    );
    expect(t.startBalance).toBe('1100.00');
    expect(at(t, '2026-11-08')).toBe('1100.00');
    expect(t.endBalance).toBe('1050.00');
  });
});

describe('transfers and currencies', () => {
  it('a transfer is the source wallet’s outgoing and the destination’s incoming movement, each in its own currency', () => {
    const day = '2026-10-28';
    const bank = buildWalletTrend(base({ walletId: 1, openingBalance: '5000.00', daily: [{ date: day, kind: 'transfer_out', total: '1000.00' }] }));
    const cash = buildWalletTrend(base({ walletId: 2, openingBalance: '200.00', daily: [{ date: day, kind: 'transfer_in', total: '1000.00' }] }));
    expect(bank).toMatchObject({ endBalance: '4000.00', direction: 'down', percent: '-20.00' });
    expect(cash).toMatchObject({ endBalance: '1200.00', direction: 'up', percent: '500.00' });
    // A USD wallet receiving a converted transfer moves in dollars; nothing is added to the EGP wallets.
    const usd = buildWalletTrend(base({ walletId: 3, currency: 'USD', openingBalance: '100.00', daily: [{ date: day, kind: 'transfer_in', total: '20.00' }] }));
    expect(usd).toMatchObject({ currency: 'USD', startBalance: '100.00', endBalance: '120.00', percent: '20.00' });
  });
});

describe('not enough history', () => {
  it('opened during the period: the line starts at its opening date, no percentage', () => {
    const t = buildWalletTrend(base({ openingDate: '2026-11-01', openingBalance: '300.00', daily: [{ date: '2026-11-05', kind: 'income', total: '100.00' }] }));
    expect(t.coverage).toBe('partial');
    expect(t.points[0]).toEqual({ date: '2026-11-01', balance: '300.00' });
    expect(t.points).toHaveLength(9);
    expect(t).toMatchObject({ startBalance: '300.00', endBalance: '400.00', direction: 'up', percent: null });
  });

  it('opened today or later: no trend at all (no points, no change)', () => {
    for (const openingDate of [END, '2026-12-01']) {
      expect(buildWalletTrend(base({ openingDate }))).toMatchObject({ coverage: 'unavailable', points: [], startBalance: null, endBalance: null, change: null, direction: null, percent: null });
    }
  });

  it('opened yesterday: a two-point line', () => {
    expect(buildWalletTrend(base({ openingDate: '2026-11-08' })).points).toHaveLength(2);
  });
});
