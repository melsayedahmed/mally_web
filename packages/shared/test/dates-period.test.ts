import { describe, expect, it } from 'vitest';
import {
  addMonths,
  currentPeriod,
  daysInMonth,
  isInPeriod,
  isInYear,
  isValidIsoDate,
  monthOf,
  nextPeriod,
  periodLabel,
  periodOf,
  periodRange,
  previousPeriod,
  todayIn,
  wholeMonthsBetween,
  yearOf,
  yearRange,
} from '../src';

describe('ISO calendar dates', () => {
  it('validates real calendar dates only', () => {
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2023-02-29')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-1-01')).toBe(false);
    expect(isValidIsoDate('01/02/2026')).toBe(false);
    expect(isValidIsoDate(20260101)).toBe(false);
  });

  it('knows month lengths including leap years', () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2025, 2)).toBe(28);
    expect(daysInMonth(2000, 2)).toBe(29);
    expect(daysInMonth(2100, 2)).toBe(28);
    expect(daysInMonth(2026, 12)).toBe(31);
  });

  it('extracts YEAR(date) and MONTH(date)', () => {
    expect(yearOf('2026-10-04')).toBe(2026);
    expect(monthOf('2026-10-04')).toBe(10);
  });

  it('adds months with end-of-month clamping and year rollover', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-11-15', 2)).toBe('2027-01-15');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
  });

  it('counts whole months', () => {
    expect(wholeMonthsBetween('2026-01-15', '2029-01-15')).toBe(36);
    expect(wholeMonthsBetween('2026-01-15', '2026-02-14')).toBe(0);
    expect(wholeMonthsBetween('2026-01-31', '2026-02-28')).toBe(1);
  });

  it('computes today in the user timezone, not the machine timezone', () => {
    // 2026-10-03 22:30 UTC is already 2026-10-04 in Cairo (UTC+3 in DST).
    const instant = new Date('2026-10-03T22:30:00Z');
    expect(todayIn('Africa/Cairo', instant)).toBe('2026-10-04');
    expect(todayIn('UTC', instant)).toBe('2026-10-03');
    expect(currentPeriod('Africa/Cairo', new Date('2026-12-31T22:30:00Z'))).toEqual({ year: 2027, month: 1 });
  });
});

describe('Month/Year period model', () => {
  it('maps a date to YEAR/MONTH', () => {
    expect(periodOf('2026-10-04')).toEqual({ year: 2026, month: 10 });
  });

  it('respects month boundaries', () => {
    const jan = { year: 2026, month: 1 };
    expect(isInPeriod('2026-01-01', jan)).toBe(true);
    expect(isInPeriod('2026-01-31', jan)).toBe(true);
    expect(isInPeriod('2026-02-01', jan)).toBe(false);
    expect(isInPeriod('2025-12-31', jan)).toBe(false);
    expect(isInPeriod('2025-01-15', jan)).toBe(false); // same month, other year
  });

  it('respects year boundaries', () => {
    expect(isInYear('2026-12-31', 2026)).toBe(true);
    expect(isInYear('2027-01-01', 2026)).toBe(false);
  });

  it('produces the inclusive/exclusive date range for SQL', () => {
    expect(periodRange({ year: 2024, month: 2 })).toEqual({
      start: '2024-02-01',
      end: '2024-02-29',
      endExclusive: '2024-03-01',
    });
    expect(periodRange({ year: 2026, month: 12 })).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
      endExclusive: '2027-01-01',
    });
    expect(yearRange(2026)).toEqual({ start: '2026-01-01', end: '2026-12-31', endExclusive: '2027-01-01' });
  });

  it('rejects invalid periods', () => {
    expect(() => periodRange({ year: 2026, month: 13 })).toThrow(RangeError);
    expect(() => periodRange({ year: 1999, month: 1 })).toThrow(RangeError);
  });

  it('navigates months across years', () => {
    expect(nextPeriod({ year: 2026, month: 12 })).toEqual({ year: 2027, month: 1 });
    expect(previousPeriod({ year: 2026, month: 1 })).toEqual({ year: 2025, month: 12 });
  });

  it('labels periods in Arabic', () => {
    expect(periodLabel({ year: 2026, month: 10 })).toBe('أكتوبر 2026');
  });
});
