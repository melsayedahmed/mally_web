import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_TIMEZONE, appTimeZone, configureTimeZone, currentPeriod, isValidTimeZone, today, todayIn } from '../src';

afterEach(() => configureTimeZone(DEFAULT_TIMEZONE));

describe('application timezone', () => {
  it('defaults to Africa/Cairo', () => {
    expect(DEFAULT_TIMEZONE).toBe('Africa/Cairo');
    expect(appTimeZone()).toBe('Africa/Cairo');
  });

  it('is configured once and then used implicitly everywhere', () => {
    configureTimeZone('Asia/Tokyo');
    expect(appTimeZone()).toBe('Asia/Tokyo');
    const instant = new Date('2026-10-04T16:00:00Z'); // Tokyo 01:00 on Oct 5
    expect(today(instant)).toBe('2026-10-05');
    expect(currentPeriod(undefined, new Date('2026-12-31T16:00:00Z'))).toEqual({ year: 2027, month: 1 });
  });

  it('rejects invalid timezones and keeps the previous value', () => {
    expect(isValidTimeZone('Africa/Cairo')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(undefined)).toBe(false);
    expect(() => configureTimeZone('Mars/Olympus')).toThrow(RangeError);
    expect(appTimeZone()).toBe('Africa/Cairo');
  });
});

describe('today() in Cairo', () => {
  it('rolls over at Cairo midnight, not UTC midnight', () => {
    // Summer (UTC+3): 21:00Z is midnight in Cairo.
    expect(today(new Date('2026-07-15T20:59:59Z'))).toBe('2026-07-15');
    expect(today(new Date('2026-07-15T21:00:00Z'))).toBe('2026-07-16');
    // Winter (UTC+2): 22:00Z is midnight in Cairo.
    expect(today(new Date('2026-01-15T21:59:59Z'))).toBe('2026-01-15');
    expect(today(new Date('2026-01-15T22:00:00Z'))).toBe('2026-01-16');
  });

  it('handles month and year boundaries the way the user sees them', () => {
    // 2026-12-31 22:30Z is already 2027-01-01 00:30 in Cairo.
    expect(today(new Date('2026-12-31T22:30:00Z'))).toBe('2027-01-01');
    expect(currentPeriod(undefined, new Date('2026-12-31T22:30:00Z'))).toEqual({ year: 2027, month: 1 });
    expect(todayIn('UTC', new Date('2026-12-31T22:30:00Z'))).toBe('2026-12-31');
  });
});
