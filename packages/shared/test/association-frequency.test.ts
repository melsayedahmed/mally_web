/**
 * Association frequency: monthly, biweekly and weekly associations share one
 * schedule calculation (periodStartDate) and one amount rule
 * (shares × contribution per share per period × periods).
 */
import { describe, expect, it } from 'vitest';
import {
  type AssociationFrequency,
  type AssociationTerms,
  associationAction,
  associationCollectionTurns,
  associationCreateSchema,
  associationCurrentPeriod,
  associationEndDate,
  associationPeriodName,
  associationTimeline,
  associationTotal,
  installmentFromShares,
  installmentNumbersInMonth,
  installmentsBehind,
  monthlyObligations,
  periodEndDate,
  periodStartDate,
  resolveAssociationAmounts,
  summarizeAssociation,
} from '../src';

const START = '2026-10-01';
const terms = (frequency: AssociationFrequency, installmentAmount = '1000.00', installmentsCount = 10, startDate = START): AssociationTerms => ({
  installmentAmount,
  installmentsCount,
  startDate,
  frequency,
});

describe('amounts are frequency-independent: shares × contribution per period × periods', () => {
  it.each(['monthly', 'biweekly', 'weekly'] as const)('%s: 10 periods × 1,000 = 10,000', (f) => {
    expect(associationTotal(terms(f))).toBe('10000.00');
  });

  it.each([
    ['0.5', '500.00', '5000.00'],
    ['1', '1000.00', '10000.00'],
    ['1.5', '1500.00', '15000.00'],
    ['2', '2000.00', '20000.00'],
  ])('%s share(s) of 1,000 → %s per period, %s collected over 10 periods', (shares, installment, collection) => {
    const a = resolveAssociationAmounts({ shares, shareAmount: '1000' });
    expect(a).toEqual({ shares, shareAmount: '1000.00', installmentAmount: installment });
    for (const f of ['monthly', 'biweekly', 'weekly'] as const) expect(associationTotal(terms(f, a.installmentAmount))).toBe(collection);
  });

  it('weekly example: 2 shares × 500 a week = 1,000 a week; 10 weeks → 10,000', () => {
    const { installmentAmount } = resolveAssociationAmounts({ shares: '2', shareAmount: '500' });
    expect(installmentAmount).toBe('1000.00');
    expect(associationTotal(terms('weekly', installmentAmount))).toBe('10000.00');
  });

  it('never rounds: an installment must come out in whole piasters', () => {
    expect(() => installmentFromShares('333.33', '1.5')).toThrow(/كسور القرش/); // 499.995 would need rounding
    expect(installmentFromShares('333.34', '1.5')).toBe('500.01');
    expect(installmentFromShares('1000', '0.5')).toBe('500.00');
  });
});

describe('the schedule (one canonical calculation)', () => {
  it('weekly: 01 Oct, 08 Oct, 15 Oct …; biweekly: 01 Oct → 14 Oct, 15 Oct → 28 Oct, 29 Oct → 11 Nov', () => {
    expect([1, 2, 3].map((k) => periodStartDate(terms('weekly'), k))).toEqual(['2026-10-01', '2026-10-08', '2026-10-15']);
    expect([1, 2, 3].map((k) => [periodStartDate(terms('biweekly'), k), periodEndDate(terms('biweekly'), k)])).toEqual([
      ['2026-10-01', '2026-10-14'],
      ['2026-10-15', '2026-10-28'],
      ['2026-10-29', '2026-11-11'],
    ]);
    expect([1, 2, 3].map((k) => [periodStartDate(terms('monthly'), k), periodEndDate(terms('monthly'), k)])).toEqual([
      ['2026-10-01', '2026-10-31'],
      ['2026-11-01', '2026-11-30'],
      ['2026-12-01', '2026-12-31'],
    ]);
  });

  it('end date = the last installment’s due date, from start, frequency and periods', () => {
    expect(associationEndDate(START, 10, 'monthly')).toBe('2027-07-01');
    expect(associationEndDate(START, 10, 'biweekly')).toBe('2027-02-04'); // + 9 × 14 days
    expect(associationEndDate(START, 10, 'weekly')).toBe('2026-12-03'); // + 9 × 7 days
    expect(associationEndDate(START, 10)).toBe('2027-07-01'); // no frequency = monthly (older associations)
    expect(summarizeAssociation(terms('weekly'), 0).endDate).toBe('2026-12-03');
  });

  it('crosses month and year boundaries, leap days and month ends', () => {
    expect([1, 2, 3].map((k) => periodStartDate(terms('weekly', '1', 10, '2026-12-24'), k))).toEqual(['2026-12-24', '2026-12-31', '2027-01-07']);
    expect(periodStartDate(terms('biweekly', '1', 10, '2028-02-22'), 2)).toBe('2028-03-07'); // 2028 is a leap year
    expect(periodStartDate(terms('biweekly', '1', 10, '2027-02-22'), 2)).toBe('2027-03-08');
    expect([1, 2, 3, 4].map((k) => periodStartDate(terms('monthly', '1', 10, '2028-01-31'), k))).toEqual([
      '2028-01-31',
      '2028-02-29',
      '2028-03-31',
      '2028-04-30',
    ]);
    expect(periodEndDate(terms('monthly', '1', 10, '2028-01-31'), 1)).toBe('2028-02-28');
    // Egypt's daylight-saving changes (late April / late October) do not move calendar dates.
    expect([1, 2, 3].map((k) => periodStartDate(terms('weekly', '1', 10, '2026-04-23'), k))).toEqual(['2026-04-23', '2026-04-30', '2026-05-07']);
    expect([1, 2].map((k) => periodStartDate(terms('weekly', '1', 10, '2026-10-26'), k))).toEqual(['2026-10-26', '2026-11-02']);
  });

  it('period names follow the frequency', () => {
    expect(associationPeriodName('monthly', 3)).toBe('الشهر 3');
    expect(associationPeriodName('biweekly', 3)).toBe('الفترة 3');
    expect(associationPeriodName('weekly', 3)).toBe('الأسبوع 3');
  });
});

describe('current period: from the date, never from the month alone', () => {
  it('weekly: 01/10 → 1, 07/10 → 1, 08/10 → 2, 15/10 → 3; before the start and after the last week', () => {
    const t = terms('weekly');
    expect(associationCurrentPeriod(t, '2026-09-30')).toEqual({ state: 'upcoming', number: null });
    expect(associationCurrentPeriod(t, '2026-10-01')).toEqual({ state: 'active', number: 1 });
    expect(associationCurrentPeriod(t, '2026-10-07')).toEqual({ state: 'active', number: 1 });
    expect(associationCurrentPeriod(t, '2026-10-08')).toEqual({ state: 'active', number: 2 });
    expect(associationCurrentPeriod(t, '2026-10-15')).toEqual({ state: 'active', number: 3 });
    expect(associationCurrentPeriod(t, '2026-12-09')).toEqual({ state: 'active', number: 10 }); // last week: 03 → 09 Dec
    expect(associationCurrentPeriod(t, '2026-12-10')).toEqual({ state: 'ended', number: null });
  });

  it('biweekly and monthly', () => {
    expect(associationCurrentPeriod(terms('biweekly'), '2026-10-14').number).toBe(1);
    expect(associationCurrentPeriod(terms('biweekly'), '2026-10-15').number).toBe(2);
    expect(associationCurrentPeriod(terms('monthly'), '2026-10-31').number).toBe(1);
    expect(associationCurrentPeriod(terms('monthly'), '2026-11-01').number).toBe(2);
    expect(associationCurrentPeriod(terms('monthly'), '2027-07-31').number).toBe(10);
    expect(associationCurrentPeriod(terms('monthly'), '2027-08-01').state).toBe('ended');
    // Month-end start: 31 Jan → 28 Feb is period 2, 30 Mar is still period 2, 31 Mar is period 3.
    const m = terms('monthly', '1', 10, '2026-01-31');
    expect(['2026-02-27', '2026-02-28', '2026-03-30', '2026-03-31'].map((d) => associationCurrentPeriod(m, d).number)).toEqual([1, 2, 2, 3]);
  });

  it('installments behind count due periods, for every frequency', () => {
    expect(installmentsBehind(terms('weekly'), 1, '2026-10-15')).toBe(2); // weeks 1–3 due, 1 paid
    expect(installmentsBehind(terms('biweekly'), 0, '2026-10-15')).toBe(2);
    expect(installmentsBehind(terms('monthly'), 0, '2026-10-15')).toBe(1);
    expect(installmentsBehind(terms('weekly'), 0, '2027-06-01')).toBe(10); // never more than the periods
  });
});

describe('collection turn and the main button (one share)', () => {
  const action = (f: AssociationFrequency, today: string, currentInstallment: number, receivedAmount = '0', turn: number | null = 6) => {
    const t = { ...terms(f), shareAmount: '1000.00' };
    const turns = associationCollectionTurns(t, turn === null ? [] : [{ id: 1, turnNumber: 1, periodNumber: turn, weight: '1', linkedReceived: '0' }], {
      receivedAmount,
      today,
    });
    return associationAction(t, { currentInstallment, turns });
  };

  it.each([
    ['weekly', '2026-11-05'],
    ['biweekly', '2026-12-10'],
    ['monthly', '2027-03-01'],
  ] as const)('%s, turn 6: collection starts %s', (f, date) => {
    expect(periodStartDate(terms(f), 6)).toBe(date);
    expect(action(f, date, 5)).toEqual({ kind: 'collect', amount: '10000.00', number: 6, turnId: 1 });
  });

  it('first, middle and last periods: «دفع القسط» with the installment', () => {
    expect(action('weekly', '2026-10-01', 0)).toEqual({ kind: 'pay', amount: '1000.00', number: 1, turnId: null });
    expect(action('biweekly', '2026-11-20', 3)).toEqual({ kind: 'pay', amount: '1000.00', number: 4, turnId: null });
    expect(action('monthly', '2027-07-01', 9)).toEqual({ kind: 'pay', amount: '1000.00', number: 10, turnId: null });
  });

  it('turn 1 and turn 10 (the last period); after collecting, back to paying; all done → nothing', () => {
    expect(action('weekly', '2026-10-01', 0, '0', 1).kind).toBe('collect');
    expect(action('weekly', '2026-12-05', 9, '0', 10)).toEqual({ kind: 'collect', amount: '10000.00', number: 10, turnId: 1 });
    expect(action('weekly', '2026-11-05', 5, '10000.00')).toEqual({ kind: 'pay', amount: '1000.00', number: 6, turnId: null });
    expect(action('weekly', '2026-11-05', 10, '10000.00')).toEqual({ kind: 'none', amount: null, number: null, turnId: null });
    expect(action('weekly', '2026-11-05', 5, '0', null).kind).toBe('pay'); // no turn set
  });

  it('timeline: every period with dates; paid, today and the turn are marked', () => {
    const t = { ...terms('biweekly'), shareAmount: '1000.00' };
    const turns = associationCollectionTurns(t, [{ id: 7, turnNumber: 1, periodNumber: 6, weight: '1', linkedReceived: '0' }], {
      receivedAmount: '0',
      today: '2026-10-20',
    });
    const tl = associationTimeline(terms('biweekly'), { currentInstallment: 2, turns, today: '2026-10-20' });
    expect(tl).toHaveLength(10);
    expect(tl[0]).toEqual({
      number: 1,
      label: 'الفترة 1',
      start: '2026-10-01',
      end: '2026-10-14',
      paid: true,
      paymentStatus: 'paid',
      paidAmount: '1000.00',
      remainingAmount: '0.00',
      isTurn: false,
      turn: null,
      isCurrent: false,
    });
    expect(tl[1]).toMatchObject({ number: 2, paid: true, isCurrent: true });
    expect(tl[5]).toMatchObject({
      number: 6,
      label: 'الفترة 6',
      start: '2026-12-10',
      isTurn: true,
      paid: false,
      turn: { id: 7, label: 'الحصة الأولى', amount: '10000.00', status: 'upcoming' },
    });
    expect(tl.filter((p) => p.isCurrent)).toHaveLength(1);
    expect(tl[9]!.end).toBe('2027-02-17');
  });
});

describe('monthly obligations with several installments a month', () => {
  it('a weekly association owes every installment falling due in the month', () => {
    expect(installmentNumbersInMonth(terms('weekly'), { year: 2026, month: 10 })).toEqual([1, 2, 3, 4, 5]); // 1, 8, 15, 22, 29 Oct
    expect(installmentNumbersInMonth(terms('biweekly'), { year: 2026, month: 10 })).toEqual([1, 2, 3]);
    expect(installmentNumbersInMonth(terms('monthly'), { year: 2026, month: 10 })).toEqual([1]);
    expect(installmentNumbersInMonth(terms('weekly'), { year: 2026, month: 12 })).toEqual([10]); // only week 10 (3 Dec) is left
    expect(installmentNumbersInMonth(terms('weekly'), { year: 2027, month: 1 })).toEqual([]);

    const o = monthlyObligations([{ id: 1, name: 'أسبوعية', currentInstallment: 2, ...terms('weekly', '500.00') }], { year: 2026, month: 10 });
    expect(o.items.map((i) => [i.installmentNumber, i.dueDate, i.paid])).toEqual([
      [1, '2026-10-01', true],
      [2, '2026-10-08', true],
      [3, '2026-10-15', false],
      [4, '2026-10-22', false],
      [5, '2026-10-29', false],
    ]);
    expect(o).toMatchObject({ total: '2500.00', paid: '1000.00', unpaid: '1500.00' });
  });
});

describe('validation', () => {
  const base = { name: 'جمعية', startDate: START, installmentsCount: 10, shareAmount: '1000' };

  it('accepts the three frequencies with shares, defaulting to monthly and one share', () => {
    expect(associationCreateSchema.parse(base)).toMatchObject({ frequency: 'monthly', shares: '1', shareAmount: '1000.00', installmentAmount: '1000.00' });
    expect(associationCreateSchema.parse({ ...base, frequency: 'weekly', shares: 1.5, collectionTurns: [6, 8] })).toMatchObject({
      frequency: 'weekly',
      shares: '1.5',
      installmentAmount: '1500.00',
      collectionTurns: [6, 8],
      myTurnNumber: 6,
    });
    expect(associationCreateSchema.parse({ ...base, frequency: 'biweekly', shares: '0.5' })).toMatchObject({ installmentAmount: '500.00' });
    // Older clients: the installment alone (one share).
    expect(associationCreateSchema.parse({ name: 'x', startDate: START, installmentsCount: 10, installmentAmount: '2000' })).toMatchObject({
      shares: '1',
      shareAmount: '2000.00',
      installmentAmount: '2000.00',
    });
  });

  it.each([
    ['an unknown frequency', { frequency: 'daily' }, 'frequency'],
    ['zero shares', { shares: 0 }, 'shares'],
    ['negative shares', { shares: '-1' }, 'shares'],
    ['three-decimal shares', { shares: '1.255' }, 'shares'],
    ['a quarter share', { shares: '1.25' }, 'shares'],
    ['a zero contribution', { shareAmount: '0' }, 'shareAmount'],
    ['a turn after the last period', { myTurnNumber: 11 }, 'myTurnNumber'],
    ['a turn of 0', { myTurnNumber: 0 }, 'myTurnNumber'],
    ['one period', { installmentsCount: 1 }, 'installmentsCount'],
    ['an invalid start date', { startDate: '2026-02-30' }, 'startDate'],
    ['an installment that is not shares × contribution', { installmentAmount: '999' }, 'installmentAmount'],
    ['a fraction of a piaster', { shares: '1.5', shareAmount: '0.01' }, 'shareAmount'],
  ])('rejects %s', (_label, extra, field) => {
    const r = associationCreateSchema.safeParse({ ...base, ...extra });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path[0])).toContain(field);
  });
});
