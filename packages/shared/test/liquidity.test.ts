/**
 * «صافي السيولة» over a period (this month, two or three): the period's days, the money still coming in it from the
 * calendar (only income not recorded or skipped, in the account's currency, each with its own box), what is owed in it
 * (only the card payments, loan installments and plain debts due by its end, a late one too) and the result.
 * Illustrative figures.
 */
import { describe, expect, it } from 'vitest';
import {
  type CalendarEvent,
  LIQUIDITY_EXTRAS,
  type NetWorthBreakdown,
  type SettlementListItem,
  expectedIncome,
  expectedIncomeElsewhere,
  expectedIncomeTotal,
  expectedOutgoing,
  expectedOutgoingElsewhere,
  liquidityDailySpending,
  liquidityDues,
  liquidityDuesTotals,
  liquidityOf,
  liquidityPeriodRange,
  liquidityTimeline,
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

describe('what is owed in the period', () => {
  const range = liquidityPeriodRange('2026-12-23', 1);
  const card = (key: string, date: string, amount: string, over: Partial<CalendarEvent> = {}) =>
    event(key, date, amount, { source: 'card_payment', type: 'cards', flow: 'expense', name: 'بطاقة البنك', url: '/credit-cards/2', ...over });
  const events = [
    card('card_payment:2:2026-12-15', '2026-12-15', '4000.00', { status: 'overdue' }),
    card('card_payment:2:2026-12-28', '2026-12-28', '1500.00'),
    card('card_payment:2u:2027-01-15', '2027-01-15', '2500.00'),
    card('card_payment:2:2026-12-05', '2026-12-05', '800.00', { status: 'done' }),
    card('card_payment:3:2026-12-20', '2026-12-20', '100.00', { currency: 'USD' }),
    event('debt_installment:7:2026-12-10', '2026-12-10', '1200.00', { source: 'debt_installment', type: 'installments', flow: 'expense', name: 'قرض العربية' }),
    event('debt_installment:8:2027-01-10', '2027-01-10', '1200.00', { source: 'debt_installment', type: 'installments', flow: 'expense', name: 'قرض العربية' }),
    // A plain debt's own due date is read from the debt: its calendar event is not counted twice.
    event('debt_due:21:2026-12-27', '2026-12-27', '700.00', { source: 'debt_due', type: 'debts', flow: 'expense' }),
    event('recurring_expense:6:2026-12-26', '2026-12-26', '900.00', { source: 'recurring_expense', type: 'recurring', flow: 'expense' }),
    // Late from last month (the calendar's overdueBefore).
    card('card_payment:2:2026-11-15', '2026-11-15', '300.00', { status: 'overdue' }),
  ];
  const debt = (id: number, dueDate: string | null, remaining: string, over: Partial<SettlementListItem> = {}): SettlementListItem => ({
    id,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    date: '2026-10-01',
    personName: `دين ${id}`,
    affectsWallet: true,
    walletId: 1,
    walletName: 'كاش',
    principal: remaining,
    settled: '0.00',
    remaining,
    settledPercent: '0',
    status: 'open',
    dueDate,
    isOverdue: false,
    repaymentsCount: 0,
    lastRepaymentDate: null,
    notes: null,
    debtType: 'simple',
    ...over,
  });
  const debts = [
    debt(21, '2026-12-27', '700.00'),
    debt(22, '2026-06-01', '2000.00'),
    debt(23, '2027-03-01', '9000.00'),
    debt(24, null, '3000.00'),
    debt(25, '2026-12-20', '0.00', { status: 'settled' }),
    debt(26, '2026-12-20', '50000.00', { debtType: 'installment' }),
  ];

  it('only what falls due by the end of the period, unpaid — late ones too; plain debts from the debts list; undated apart', () => {
    const r = liquidityDues(events, debts, range, 'EGP', '2026-12-23');
    expect(r.dues.map((d) => [d.key, d.kind, d.overdue])).toEqual([
      ['debt:22', 'debt', true],
      ['card_payment:2:2026-11-15', 'card', true],
      ['debt_installment:7:2026-12-10', 'installment', true],
      ['card_payment:2:2026-12-15', 'card', true],
      ['debt:21', 'debt', false],
      ['card_payment:2:2026-12-28', 'card', false],
    ]);
    expect(r.undated.map((d) => [d.key, d.amount])).toEqual([['debt:24', '3000.00']]);
    expect(r.elsewhere).toBe(1);
  });

  it('a longer period takes the next months too (the card payment and installment of January)', () => {
    const r = liquidityDues(events, debts, liquidityPeriodRange('2026-12-23', 2), 'EGP', '2026-12-23');
    expect(r.dues.map((d) => d.key)).toContain('card_payment:2u:2027-01-15');
    // What isn't on a statement yet says so (its key's record ends with «u»).
    expect(r.dues.filter((d) => d.unbilled).map((d) => d.key)).toEqual(['card_payment:2u:2027-01-15']);
    expect(r.dues.map((d) => d.key)).toContain('debt_installment:8:2027-01-10');
    expect(r.dues.map((d) => d.key)).not.toContain('debt:23');
  });

  it('the totals leave out the unticked ones — an undated debt counts too until unticked; the result uses them', () => {
    const { dues, undated } = liquidityDues(events, debts, range, 'EGP', '2026-12-23');
    // Cards 300 + 4000 + 1500; debts 2000 + 1200 + 700, and the undated 3000.
    expect(liquidityDuesTotals(dues, undated, new Set())).toEqual({ cards: '5800.00', debts: '6900.00' });
    expect(liquidityDuesTotals(dues, undated, new Set(['card_payment:2:2026-12-15', 'debt:22', 'debt:24']))).toEqual({ cards: '1800.00', debts: '1900.00' });
    // 20000 − (5800 + 6900) = 7300 instead of 20000 − (12000 + 5000) = 3000.
    expect(liquidityOf(b, [], '0.00', liquidityDuesTotals(dues, undated, new Set()))).toBe('7300.00');
    expect(liquidityOf(b, ['loans'], '2000.00', { cards: '0.00', debts: '0.00' })).toBe('25000.00');
  });
});

describe('money going out, the daily spending and the way day by day', () => {
  const range = liquidityPeriodRange('2026-12-23', 1);
  const out = (key: string, date: string, amount: string | null, over: Partial<CalendarEvent> = {}) =>
    event(key, date, amount, { source: 'recurring_expense', type: 'recurring', flow: 'expense', ...over });
  const events = [
    out('recurring_expense:6:2026-12-26', '2026-12-26', '900.00'),
    out('recurring_expense:6:2026-12-05', '2026-12-05', '900.00', { status: 'done' }),
    out('recurring_expense:7:2026-12-15', '2026-12-15', '300.00', { status: 'overdue' }),
    out('recurring_expense:8:2026-12-28', '2026-12-28', '50.00', { status: 'skipped' }),
    out('recurring_expense:9:2026-12-29', '2026-12-29', '20.00', { currency: 'USD' }),
    out('association_payment:3:2026-12-30', '2026-12-30', '2000.00', { source: 'association_payment', type: 'associations', name: 'جمعية الشغل' }),
    out('association_payment:3:2027-01-30', '2027-01-30', '2000.00', { source: 'association_payment', type: 'associations' }),
    // What is owed, money coming and neutral ones are not «going out».
    out('card_payment:2:2026-12-28', '2026-12-28', '1500.00', { source: 'card_payment', type: 'cards' }),
    event('salary:1:2026-12-25', '2026-12-25', '15000.00'),
    out('recurring_transfer:4:2026-12-27', '2026-12-27', '1000.00', { source: 'recurring_transfer', flow: 'neutral' }),
  ];

  it('only recurring expenses and association installments not recorded or skipped, dated in the period, in the account currency — a late one too', () => {
    expect(expectedOutgoing(events, range, 'EGP').map((e) => e.key)).toEqual([
      'recurring_expense:7:2026-12-15',
      'recurring_expense:6:2026-12-26',
      'association_payment:3:2026-12-30',
    ]);
    expect(expectedOutgoingElsewhere(events, range, 'EGP')).toBe(1);
    expect(expectedOutgoing(events, liquidityPeriodRange('2026-12-23', 2), 'EGP').map((e) => e.key)).toContain('association_payment:3:2027-01-30');
  });

  it('the daily spending: every day after today to the end of the period (none on its last day)', () => {
    expect(liquidityDailySpending('150.00', '2026-12-23', range)).toEqual({ days: 8, total: '1200.00' });
    expect(liquidityDailySpending('150.00', '2026-12-31', range)).toEqual({ days: 0, total: '0.00' });
    expect(liquidityDailySpending('100.00', '2026-12-23', liquidityPeriodRange('2026-12-23', 2))).toEqual({ days: 39, total: '3900.00' });
  });

  it('day by day: late and undated ones today, the lowest day before the salary, the end is the result', () => {
    // 2000 today; −300 late (today), +15000 on the 25th, −900 on the 26th, −1500 on the 28th, −2000 on the 30th; 150 a day after today.
    const moves = [
      { date: '2026-12-15', amount: '-300.00' },
      { date: null, amount: '-500.00' },
      { date: '2026-12-25', amount: '15000.00' },
      { date: '2026-12-26', amount: '-900.00' },
      { date: '2026-12-28', amount: '-1500.00' },
      { date: '2026-12-30', amount: '-2000.00' },
      { date: '2027-01-05', amount: '-99999.00' },
    ];
    const t = liquidityTimeline('2000.00', moves, '150.00', '2026-12-23', range);
    // Today 2000 − 800 = 1200; the 24th 1050 (the lowest, before the salary on the 25th).
    expect(t.lowest).toEqual({ date: '2026-12-24', balance: '1050.00' });
    expect(t.belowZero).toBeNull();
    // 2000 − 800 + 15000 − 900 − 1500 − 2000 − 8 × 150 (the move after the period is not on the way).
    expect(t.end).toBe('10600.00');
    expect(t.months).toEqual([{ end: '2026-12-31', balance: '10600.00', lowest: { date: '2026-12-24', balance: '1050.00' } }]);
    // The same as the page's formula: liquidityOf with the same parts.
    const b0: NetWorthBreakdown = { ...b, wallets: '2000.00', cardCredit: '0.00' };
    expect(liquidityOf(b0, [], '15000.00', { cards: '1500.00', debts: '800.00' }, '4100.00')).toBe(t.end);
  });

  it('below zero on the way, and month by month over two months', () => {
    const two = liquidityPeriodRange('2026-12-23', 2);
    const t = liquidityTimeline('500.00', [{ date: '2026-12-26', amount: '-900.00' }, { date: '2027-01-01', amount: '15000.00' }], '100.00', '2026-12-23', two);
    expect(t.belowZero).toBe('2026-12-26');
    // The 31st: 500 − 900 − 8 × 100 = −1200 (the lowest); January: +15000 − 31 × 100.
    expect(t.lowest).toEqual({ date: '2026-12-31', balance: '-1200.00' });
    expect(t.months).toEqual([
      { end: '2026-12-31', balance: '-1200.00', lowest: { date: '2026-12-31', balance: '-1200.00' } },
      { end: '2027-01-31', balance: '10700.00', lowest: { date: '2027-01-31', balance: '10700.00' } },
    ]);
    expect(t.end).toBe('10700.00');
  });
});
