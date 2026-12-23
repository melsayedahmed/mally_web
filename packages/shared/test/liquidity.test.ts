/**
 * «صافي السيولة» over a period (this month, two or three): the period's days, the money still coming in it from the
 * calendar (only income not recorded or skipped, in the account's currency, each with its own box) and the result.
 * Illustrative figures.
 */
import { describe, expect, it } from 'vitest';
import {
  type CalendarEvent,
  LIQUIDITY_EXTRAS,
  type NetWorthBreakdown,
  expectedIncome,
  expectedIncomeElsewhere,
  expectedIncomeTotal,
  liquidityOf,
  liquidityPeriodRange,
} from '../src';

const b: NetWorthBreakdown = {
  wallets: '20000.00',
  cardCredit: '0.00',
  loans: '3000.00',
  gold: '10000.00',
  silver: '0.00',
  certificates: '50000.00',
  stocks: '0.00',
  clouds: '0.00',
  assets: '0.00',
  debts: '5000.00',
  cardDebt: '12000.00',
  assetInstallments: '0.00',
};

const event = (key: string, date: string, amount: string | null, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key,
  type: 'salary',
  source: 'salary',
  flow: 'income',
  date,
  name: key,
  number: null,
  count: null,
  amount,
  total: null,
  currency: 'EGP',
  walletId: 1,
  walletName: 'البنك',
  status: 'scheduled',
  url: '/payday',
  ...over,
});

describe('the period', () => {
  it('from the 1st of this month to the end of the last month, across the year end and February', () => {
    expect(liquidityPeriodRange('2026-12-23', 1)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(liquidityPeriodRange('2026-12-23', 2)).toEqual({ from: '2026-12-01', to: '2027-01-31' });
    expect(liquidityPeriodRange('2026-12-23', 3)).toEqual({ from: '2026-12-01', to: '2027-02-28' });
    expect(liquidityPeriodRange('2028-01-31', 2)).toEqual({ from: '2028-01-01', to: '2028-02-29' });
    expect(liquidityPeriodRange('2026-06-01', 1)).toEqual({ from: '2026-06-01', to: '2026-06-30' });
  });
});

describe('money still coming in', () => {
  const range = liquidityPeriodRange('2026-12-23', 1);
  const events = [
    event('salary:1:2026-12-25', '2026-12-25', '15000.00'),
    event('recurring_income:4:2026-12-10', '2026-12-10', '2000.00', { source: 'recurring_income', type: 'recurring', status: 'overdue' }),
    event('salary:1:2026-12-01', '2026-12-01', '15000.00', { status: 'done' }),
    event('recurring_income:5:2026-12-05', '2026-12-05', '500.00', { source: 'recurring_income', type: 'recurring', status: 'skipped' }),
    event('recurring_expense:6:2026-12-26', '2026-12-26', '900.00', { source: 'recurring_expense', type: 'recurring', flow: 'expense' }),
    event('loan_due:7:2026-12-28', '2026-12-28', '1000.00', { source: 'loan_due', type: 'loans', flow: 'neutral' }),
    event('freelance_payment:8:2026-12-30', '2026-12-30', null, { source: 'freelance_payment', type: 'freelance' }),
    event('association_collection:9:2027-01-05', '2027-01-05', '24000.00', { source: 'association_collection', type: 'associations' }),
    event('recurring_income:10:2026-12-20', '2026-12-20', '300.00', { source: 'recurring_income', type: 'recurring', currency: 'USD' }),
  ];

  it('only income not recorded or skipped, dated in the period, with an amount, in the account currency — a late one too; oldest first', () => {
    expect(expectedIncome(events, range, 'EGP').map((e) => e.key)).toEqual(['recurring_income:4:2026-12-10', 'salary:1:2026-12-25']);
    expect(expectedIncomeElsewhere(events, range, 'EGP')).toBe(1);
  });

  it('a longer period brings the next months in (the association collection in January)', () => {
    expect(expectedIncome(events, liquidityPeriodRange('2026-12-23', 2), 'EGP').map((e) => e.key)).toEqual([
      'recurring_income:4:2026-12-10',
      'salary:1:2026-12-25',
      'association_collection:9:2027-01-05',
    ]);
  });

  it('each one has its own box: the total leaves out the unticked ones; the result adds it', () => {
    const expected = expectedIncome(events, range, 'EGP');
    expect(expectedIncomeTotal(expected, new Set())).toBe('17000.00');
    expect(expectedIncomeTotal(expected, new Set(['salary:1:2026-12-25']))).toBe('2000.00');
    // 20000 − (12000 + 5000) = 3000; with the money coming: 3000 + 17000.
    expect(liquidityOf(b, [])).toBe('3000.00');
    expect(liquidityOf(b, [], expectedIncomeTotal(expected, new Set()))).toBe('20000.00');
    expect(liquidityOf(b, ['loans'], '2000.00')).toBe('8000.00');
    // Nothing coming: every extra is the net worth, as before.
    expect(liquidityOf(b, LIQUIDITY_EXTRAS)).toBe('66000.00');
  });
});
