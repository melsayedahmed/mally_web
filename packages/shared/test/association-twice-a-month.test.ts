/**
 * Twice-a-month associations (مرتين شهريًا): installments on two fixed days of
 * every month — not every 14 days. A day a month lacks becomes its last day.
 * Every-two-weeks and monthly associations keep their schedules.
 */
import { describe, expect, it } from 'vitest';
import {
  type AssociationTerms,
  associationCollectionTurns,
  associationCreateSchema,
  associationCurrentPeriod,
  associationEndDate,
  associationScheduleLabel,
  associationScheduleProblem,
  associationTimeline,
  associationTotal,
  associationUpdateSchema,
  collectionTurnWeights,
  installmentNumbersInMonth,
  installmentsBehind,
  monthDayDates,
  monthDaysProblem,
  monthlyObligations,
  nextMonthDayDate,
  periodEndDate,
  periodStartDate,
} from '../src';

const twice = (monthDay1: number, monthDay2: number, startDate: string, installmentsCount = 24, installmentAmount = '1000.00'): AssociationTerms => ({
  installmentAmount,
  installmentsCount,
  startDate,
  frequency: 'semimonthly',
  monthDay1,
  monthDay2,
});
const dates = (t: AssociationTerms) => Array.from({ length: t.installmentsCount }, (_, k) => periodStartDate(t, k + 1));

describe('the 1st and the 15th stay the 1st and the 15th', () => {
  const t = twice(1, 15, '2026-01-01');

  it('every month, whatever its length (31, 28, 31, 30 …)', () => {
    expect(dates(t).slice(0, 8)).toEqual(['2026-01-01', '2026-01-15', '2026-02-01', '2026-02-15', '2026-03-01', '2026-03-15', '2026-04-01', '2026-04-15']);
    for (const d of dates(t)) expect(['01', '15']).toContain(d.slice(8));
    expect(associationEndDate(t, t.installmentsCount)).toBe('2026-12-15');
  });

  it('is not every 14 days: two weeks from 1 January drift to the 29th, the 12th …', () => {
    const fortnight = { ...t, frequency: 'biweekly' as const, monthDay1: null, monthDay2: null };
    expect(dates(fortnight).slice(0, 4)).toEqual(['2026-01-01', '2026-01-15', '2026-01-29', '2026-02-12']);
    expect(periodStartDate(t, 3)).toBe('2026-02-01');
    expect(periodStartDate(fortnight, 3)).not.toBe(periodStartDate(t, 3));
  });

  it('monthly is unchanged', () => {
    const monthly = { ...t, frequency: 'monthly' as const, monthDay1: null, monthDay2: null };
    expect(dates(monthly).slice(0, 3)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
  });

  it('two installments fall due in each month; amounts follow periods as for every frequency', () => {
    expect(installmentNumbersInMonth(t, { year: 2026, month: 2 })).toEqual([3, 4]);
    expect(installmentNumbersInMonth(t, { year: 2027, month: 1 })).toEqual([]);
    expect(associationTotal(t)).toBe('24000.00');
    expect(monthlyObligations([{ id: 1, name: 'جمعية', ...t, currentInstallment: 2 }], { year: 2026, month: 2 }).items.map((i) => i.installmentNumber)).toEqual([3, 4]);
  });
});

describe('a day a month lacks becomes its last day (28-, 29-, 30- and 31-day months)', () => {
  it('15 and 31: 31 January, 28 February, 31 March, 30 April', () => {
    expect(dates(twice(15, 31, '2026-01-15', 8))).toEqual([
      '2026-01-15', '2026-01-31', '2026-02-15', '2026-02-28', '2026-03-15', '2026-03-31', '2026-04-15', '2026-04-30',
    ]);
  });

  it('leap year: 29 February 2028 for 31 (and for 30); 28 February in 2027 and in 2100', () => {
    expect(periodStartDate(twice(15, 31, '2028-02-15'), 2)).toBe('2028-02-29');
    expect(periodStartDate(twice(1, 30, '2028-02-01'), 2)).toBe('2028-02-29');
    expect(periodStartDate(twice(1, 30, '2027-02-01'), 2)).toBe('2027-02-28');
    expect(monthDayDates(2100, 2, 14, 29)).toEqual(['2100-02-14', '2100-02-28']);
    expect(monthDayDates(2000, 2, 14, 29)).toEqual(['2000-02-14', '2000-02-29']);
  });

  it('a 31st lands back on the 31st after a short month (no drift to the 30th)', () => {
    const d = dates(twice(10, 31, '2026-04-10', 6));
    expect(d).toEqual(['2026-04-10', '2026-04-30', '2026-05-10', '2026-05-31', '2026-06-10', '2026-06-30']);
  });

  it('every period ends the day before the next one starts, across month ends and years', () => {
    const t = twice(15, 31, '2027-11-15', 8);
    expect(periodEndDate(t, 1)).toBe('2027-11-29'); // next: 30 November
    expect(periodEndDate(t, 2)).toBe('2027-12-14');
    expect(periodEndDate(t, 4)).toBe('2028-01-14');
    expect(periodStartDate(t, 6)).toBe('2028-01-31');
    expect(periodStartDate(t, 7)).toBe('2028-02-15');
    expect(periodEndDate(t, 7)).toBe('2028-02-28'); // 29 February 2028 is period 8
    expect(periodStartDate(t, 8)).toBe('2028-02-29');
  });
});

describe('custom day combinations and a start on the second day', () => {
  it.each([
    [5, 20, '2026-06-05', ['2026-06-05', '2026-06-20', '2026-07-05', '2026-07-20']],
    [10, 25, '2026-03-25', ['2026-03-25', '2026-04-10', '2026-04-25', '2026-05-10']],
    [1, 16, '2026-12-16', ['2026-12-16', '2027-01-01', '2027-01-16', '2027-02-01']],
    [27, 31, '2026-02-27', ['2026-02-27', '2026-02-28', '2026-03-27', '2026-03-31']],
  ] as const)('days %i and %i from %s', (d1, d2, start, first) => {
    expect(dates(twice(d1, d2, start, 4))).toEqual(first);
  });

  it('today\'s period, the periods behind and the timeline agree with the dates, day by day', () => {
    const t = twice(10, 25, '2026-03-25', 30);
    for (let k = 1; k <= t.installmentsCount; k++) {
      expect(associationCurrentPeriod(t, periodStartDate(t, k))).toEqual({ state: 'active', number: k });
      expect(associationCurrentPeriod(t, periodEndDate(t, k))).toEqual({ state: 'active', number: k });
    }
    expect(associationCurrentPeriod(t, '2026-03-24')).toEqual({ state: 'upcoming', number: null });
    expect(associationCurrentPeriod(t, '2026-04-09')).toEqual({ state: 'active', number: 1 });
    expect(installmentsBehind(t, 0, '2026-04-25')).toBe(3);
    const timeline = associationTimeline(t, { currentInstallment: 0, turns: [], today: '2026-04-12' });
    expect(timeline.slice(0, 3).map((i) => [i.label, i.start, i.end])).toEqual([
      ['الفترة 1', '2026-03-25', '2026-04-09'],
      ['الفترة 2', '2026-04-10', '2026-04-24'],
      ['الفترة 3', '2026-04-25', '2026-05-09'],
    ]);
  });
});

describe('shares and receiving turns', () => {
  it('2 shares = 2 separate turns, each on its own configured date with a whole pot', () => {
    const t = { ...twice(1, 15, '2026-01-01', 12), shareAmount: '500.00' };
    expect(collectionTurnWeights('2')).toEqual(['1', '1']);
    const turns = associationCollectionTurns(
      t,
      [
        { id: 1, turnNumber: 1, periodNumber: 4, weight: '1', linkedReceived: '0' },
        { id: 2, turnNumber: 2, periodNumber: 11, weight: '1', linkedReceived: '0' },
      ],
      { receivedAmount: '0', today: '2026-01-01' },
    );
    expect(turns.map((x) => [x.label, x.periodLabel, x.date, x.amount])).toEqual([
      ['الحصة الأولى', 'الفترة 4', '2026-02-15', '6000.00'],
      ['الحصة الثانية', 'الفترة 11', '2026-06-01', '6000.00'],
    ]);
  });

  it('1.5 shares: a whole turn and a half turn, on their dates', () => {
    const t = { ...twice(15, 31, '2026-01-15', 6), shareAmount: '1000.00' };
    const turns = associationCollectionTurns(
      t,
      [
        { id: 1, turnNumber: 1, periodNumber: 2, weight: '1', linkedReceived: '0' },
        { id: 2, turnNumber: 2, periodNumber: 4, weight: '0.5', linkedReceived: '0' },
      ],
      { receivedAmount: '0', today: '2026-01-15' },
    );
    expect(turns.map((x) => [x.date, x.amount])).toEqual([
      ['2026-01-31', '6000.00'],
      ['2026-02-28', '3000.00'],
    ]);
  });
});

describe('checks', () => {
  it.each([
    [null, 15, 'حدد يومي الدفع في الشهر (مثل 1 و15)'],
    [0, 15, 'يوم الدفع يكون من 1 إلى 31'],
    [1, 32, 'يوم الدفع يكون من 1 إلى 31'],
    [15, 1, 'اليوم الأول يكون قبل اليوم الثاني في الشهر'],
    [10, 10, 'اليوم الأول يكون قبل اليوم الثاني في الشهر'],
    [28, 31, 'اليوم الأول لا يتجاوز 27 حتى يقع اليومان في تاريخين مختلفين في فبراير أيضًا'],
  ] as const)('days %s and %s are refused', (d1, d2, message) => {
    expect(monthDaysProblem(d1, d2)).toBe(message);
  });

  it('the start date must be one of the payment days of its month (31 → 30 in April)', () => {
    expect(associationScheduleProblem(twice(1, 15, '2026-01-02'))).toBe('تاريخ البداية يكون أحد يومي الدفع في شهره: 2026-01-01 أو 2026-01-15');
    expect(associationScheduleProblem(twice(15, 31, '2026-04-30'))).toBeNull();
    expect(associationScheduleProblem({ startDate: '2026-01-02', frequency: 'biweekly' })).toBeNull();
    expect(nextMonthDayDate('2026-01-02', 1, 15)).toBe('2026-01-15');
    expect(nextMonthDayDate('2026-01-16', 1, 15)).toBe('2026-02-01');
    expect(nextMonthDayDate('2026-02-20', 15, 31)).toBe('2026-02-28');
  });

  it('the request schema: days required for twice a month, ignored for other frequencies', () => {
    const base = { name: 'جمعية', startDate: '2026-01-01', installmentsCount: 10, shareAmount: '1000' };
    const ok = associationCreateSchema.parse({ ...base, frequency: 'semimonthly', monthDay1: 1, monthDay2: 15 });
    expect(ok).toMatchObject({ frequency: 'semimonthly', monthDay1: 1, monthDay2: 15 });
    expect(associationCreateSchema.parse({ ...base, frequency: 'biweekly', monthDay1: 1, monthDay2: 15 })).toMatchObject({ monthDay1: null, monthDay2: null });
    const issues = (input: object) => associationCreateSchema.safeParse({ ...base, ...input }).error?.issues.map((i) => [i.path.join('.'), i.message]);
    expect(issues({ frequency: 'semimonthly' })).toEqual([['monthDay1', 'حدد يومي الدفع في الشهر (مثل 1 و15)']]);
    expect(issues({ frequency: 'semimonthly', monthDay1: 15, monthDay2: 1 })).toEqual([['monthDay2', 'اليوم الأول يكون قبل اليوم الثاني في الشهر']]);
    expect(issues({ frequency: 'semimonthly', monthDay1: 28, monthDay2: 31 })).toEqual([['monthDay1', 'اليوم الأول لا يتجاوز 27 حتى يقع اليومان في تاريخين مختلفين في فبراير أيضًا']]);
    expect(issues({ frequency: 'semimonthly', monthDay1: 5, monthDay2: 20 })?.[0]?.[0]).toBe('startDate');
    expect(issues({ frequency: 'semimonthly', monthDay1: 1, monthDay2: 40 })?.[0]?.[0]).toBe('monthDay2');
    expect(associationUpdateSchema.safeParse({ frequency: 'semimonthly', monthDay1: 20, monthDay2: 5 }).success).toBe(false);
    expect(associationUpdateSchema.safeParse({ monthDay1: 5, monthDay2: 20 }).success).toBe(true);
  });

  it('labels name the days', () => {
    expect(associationScheduleLabel({ frequency: 'semimonthly', monthDay1: 1, monthDay2: 15 })).toBe('مرتين شهريًا (يوم 1 و15)');
    expect(associationScheduleLabel({ frequency: 'biweekly' })).toBe('كل أسبوعين');
    expect(associationScheduleLabel({})).toBe('شهري');
  });
});
