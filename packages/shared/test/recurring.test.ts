import { describe, expect, it } from 'vitest';
import {
  type RecurrenceRule,
  firstIndexOnOrAfter,
  frequencyLabel,
  occurrenceDate,
  recurringCreateSchema,
  recurringUpdateSchema,
  upcomingDates,
  withinLimits,
} from '../src';

const dates = (rule: RecurrenceRule, n: number) => Array.from({ length: n }, (_, i) => occurrenceDate(rule, i));

describe('occurrence dates', () => {
  it('monthly on the 31st: last day of short months, back to the 31st afterwards (no drift)', () => {
    expect(dates({ startDate: '2026-01-31', frequency: 'monthly', interval: 1 }, 6)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
    ]);
  });

  it('monthly on the 30th / 29th through February, including a leap year', () => {
    expect(dates({ startDate: '2028-01-30', frequency: 'monthly', interval: 1 }, 3)).toEqual(['2028-01-30', '2028-02-29', '2028-03-30']);
    expect(dates({ startDate: '2027-01-29', frequency: 'monthly', interval: 1 }, 3)).toEqual(['2027-01-29', '2027-02-28', '2027-03-29']);
  });

  it('every 2 months, quarterly and yearly (Feb 29 → Feb 28 outside leap years)', () => {
    expect(dates({ startDate: '2026-08-31', frequency: 'monthly', interval: 2 }, 4)).toEqual(['2026-08-31', '2026-10-31', '2026-12-31', '2027-02-28']);
    expect(dates({ startDate: '2026-11-30', frequency: 'quarterly', interval: 1 }, 4)).toEqual(['2026-11-30', '2027-02-28', '2027-05-30', '2027-08-30']);
    expect(dates({ startDate: '2028-02-29', frequency: 'yearly', interval: 1 }, 5)).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);
  });

  it('daily and weekly cross month and year boundaries', () => {
    expect(dates({ startDate: '2026-12-30', frequency: 'daily', interval: 1 }, 4)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(dates({ startDate: '2026-12-25', frequency: 'weekly', interval: 2 }, 3)).toEqual(['2026-12-25', '2027-01-08', '2027-01-22']);
    expect(dates({ startDate: '2028-02-28', frequency: 'daily', interval: 1 }, 3)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
  });

  it('rejects negative or fractional indexes', () => {
    expect(() => occurrenceDate({ startDate: '2026-01-01', frequency: 'daily', interval: 1 }, -1)).toThrow();
    expect(() => occurrenceDate({ startDate: '2026-01-01', frequency: 'daily', interval: 1 }, 1.5)).toThrow();
  });
});

describe('first occurrence on or after a date', () => {
  it('matches a brute-force search for many schedules', () => {
    const rules: RecurrenceRule[] = [];
    for (const frequency of ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const) {
      for (const interval of [1, 2, 5, 12]) {
        for (const startDate of ['2024-01-31', '2025-02-28', '2026-06-15', '2028-02-29']) rules.push({ startDate, frequency, interval });
      }
    }
    for (const rule of rules) {
      for (const target of ['2020-01-01', '2026-03-01', '2027-12-31', '2031-07-15']) {
        let expected = 0;
        while (occurrenceDate(rule, expected) < target) expected++;
        expect(firstIndexOnOrAfter(rule, target)).toBe(expected);
      }
    }
  });
});

describe('end conditions', () => {
  const rule = { startDate: '2026-01-31', frequency: 'monthly' as const, interval: 1 };
  it('a maximum number of occurrences', () => {
    expect(withinLimits({ ...rule, maxOccurrences: 3 }, 2)).toBe(true);
    expect(withinLimits({ ...rule, maxOccurrences: 3 }, 3)).toBe(false);
  });
  it('an end date (inclusive)', () => {
    expect(withinLimits({ ...rule, endDate: '2026-03-31' }, 2)).toBe(true);
    expect(withinLimits({ ...rule, endDate: '2026-03-30' }, 2)).toBe(false);
    expect(upcomingDates({ ...rule, endDate: '2026-04-15' }, 0, 10)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
  });
});

describe('validation', () => {
  const base = { name: 'إيجار', amount: '3000', frequency: 'monthly', startDate: '2026-11-01', walletId: 1 };

  it('requires the references of each kind', () => {
    expect(recurringCreateSchema.safeParse({ ...base, kind: 'expense', categoryId: 2 }).success).toBe(true);
    expect(recurringCreateSchema.safeParse({ ...base, kind: 'expense' }).success).toBe(false);
    expect(recurringCreateSchema.safeParse({ ...base, kind: 'income', incomeSourceId: 3 }).success).toBe(true);
    expect(recurringCreateSchema.safeParse({ ...base, kind: 'transfer', toWalletId: 1 }).success).toBe(false);
    expect(recurringCreateSchema.safeParse({ ...base, kind: 'transfer', toWalletId: 2 }).success).toBe(true);
    expect(recurringCreateSchema.safeParse({ ...base, kind: 'refund', categoryId: 2 }).success).toBe(false);
  });

  it('rejects bad amounts, intervals, dates and names', () => {
    const ok = { ...base, kind: 'expense', categoryId: 2 };
    for (const bad of [
      { amount: '0' },
      { amount: '-5' },
      { amount: '1.234' },
      { interval: 0 },
      { interval: 13 },
      { startDate: '2026-02-30' },
      { endDate: '2026-10-01' },
      { maxOccurrences: 0 },
      { name: '' },
      { name: 'x'.repeat(101) },
      { name: 'a\u0000b' },
      { frequency: 'hourly' },
    ]) {
      expect(recurringCreateSchema.safeParse({ ...ok, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    const parsed = recurringCreateSchema.parse(ok);
    expect(parsed).toMatchObject({ interval: 1, autoCreate: true, endDate: null, maxOccurrences: null, amount: '3000.00' });
  });

  it('edits never change the kind or set unknown fields', () => {
    expect(recurringUpdateSchema.safeParse({ kind: 'income' }).success).toBe(false);
    expect(recurringUpdateSchema.safeParse({ userId: 7 }).success).toBe(false);
    expect(recurringUpdateSchema.parse({ amount: '10' })).toEqual({ amount: '10.00' });
  });
});

it('labels the frequency in Arabic', () => {
  expect(frequencyLabel('monthly', 1)).toBe('كل شهر');
  expect(frequencyLabel('weekly', 2)).toBe('كل أسبوعين');
  expect(frequencyLabel('monthly', 3)).toBe('كل 3 أشهر');
  expect(frequencyLabel('daily', 11)).toBe('كل 11 يوماً');
});
