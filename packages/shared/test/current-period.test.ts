/**
 * Regression: the app reopened on a stale month (September) in October 2026.
 * Root cause: the selected month was saved permanently in the browser and
 * restored on every visit. The current month must always come from the
 * clock, in the app timezone (Africa/Cairo). All instants here are fixed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TIMEZONE,
  configureTimeZone,
  currentPeriod,
  followCurrentPeriod,
  initialSelectedPeriod,
  periodLabel,
  today,
} from '../src';

const at = (iso: string) => new Date(iso);

afterEach(() => configureTimeZone(DEFAULT_TIMEZONE));

describe('current month comes from the clock in Cairo time', () => {
  it('5 Oct 2026 00:45 UTC is October 2026 in Cairo', () => {
    const now = at('2026-10-05T00:45:00Z');
    expect(today(now)).toBe('2026-10-05');
    expect(currentPeriod(DEFAULT_TIMEZONE, now)).toEqual({ year: 2026, month: 10 });
    expect(periodLabel(currentPeriod(DEFAULT_TIMEZONE, now))).toBe('أكتوبر 2026');
  });

  it('30 Sep → 1 Oct follows Cairo midnight (UTC+3 in summer), not UTC', () => {
    expect(currentPeriod(DEFAULT_TIMEZONE, at('2026-09-30T20:59:00Z'))).toEqual({ year: 2026, month: 9 }); // 23:59 Cairo
    // Still 30 Sep in UTC, already 1 Oct in Cairo.
    expect(today(at('2026-09-30T21:30:00Z'))).toBe('2026-10-01');
    expect(currentPeriod(DEFAULT_TIMEZONE, at('2026-09-30T21:30:00Z'))).toEqual({ year: 2026, month: 10 });
  });

  it('31 Dec → 1 Jan changes the year at Cairo midnight (UTC+2 in winter)', () => {
    expect(currentPeriod(DEFAULT_TIMEZONE, at('2026-12-31T21:59:00Z'))).toEqual({ year: 2026, month: 12 });
    expect(currentPeriod(DEFAULT_TIMEZONE, at('2026-12-31T22:30:00Z'))).toEqual({ year: 2027, month: 1 });
    expect(today(at('2026-12-31T22:30:00Z'))).toBe('2027-01-01');
  });

  it('leap day: 29 Feb 2028 exists and is February; 1 Mar follows', () => {
    expect(today(at('2028-02-28T22:30:00Z'))).toBe('2028-02-29');
    expect(currentPeriod(DEFAULT_TIMEZONE, at('2028-02-28T22:30:00Z'))).toEqual({ year: 2028, month: 2 });
    expect(currentPeriod(DEFAULT_TIMEZONE, at('2028-02-29T22:30:00Z'))).toEqual({ year: 2028, month: 3 });
  });

  it('does not depend on the machine timezone: the configured app timezone decides', () => {
    const now = at('2026-09-30T21:30:00Z');
    configureTimeZone('UTC');
    expect(currentPeriod(undefined, now)).toEqual({ year: 2026, month: 9 });
    configureTimeZone('Africa/Cairo');
    expect(currentPeriod(undefined, now)).toEqual({ year: 2026, month: 10 });
  });
});

describe('the month the app opens on', () => {
  const now = at('2026-10-05T00:45:00Z');

  it('a new visit opens on the actual current month, whatever was picked before', () => {
    expect(initialSelectedPeriod(null, now)).toEqual({ year: 2026, month: 10 });
    expect(initialSelectedPeriod(undefined, now)).toEqual({ year: 2026, month: 10 });
  });

  it('within the same browser session the picked month is kept (page changes, reloads)', () => {
    expect(initialSelectedPeriod({ year: 2026, month: 9 }, now)).toEqual({ year: 2026, month: 9 });
    expect(initialSelectedPeriod({ year: 2025, month: 12 }, now)).toEqual({ year: 2025, month: 12 });
  });

  it('a corrupted or invalid session value falls back to the current month', () => {
    for (const bad of [{ year: 2026, month: 13 }, { year: 2026 }, { year: '2026', month: 9 }, 'september', 42, [], { year: 1999, month: 1 }]) {
      expect(initialSelectedPeriod(bad, now), JSON.stringify(bad)).toEqual({ year: 2026, month: 10 });
    }
  });

  it('when the month changes while the app is open, a user on the current month moves with it', () => {
    const sep = { year: 2026, month: 9 };
    const oct = { year: 2026, month: 10 };
    expect(followCurrentPeriod(sep, sep, oct)).toEqual(oct);
    // Looking at another month: stays there.
    expect(followCurrentPeriod({ year: 2026, month: 3 }, sep, oct)).toEqual({ year: 2026, month: 3 });
    // December → January crosses the year.
    expect(followCurrentPeriod({ year: 2026, month: 12 }, { year: 2026, month: 12 }, { year: 2027, month: 1 })).toEqual({ year: 2027, month: 1 });
    // No change of month: nothing moves.
    expect(followCurrentPeriod(oct, oct, oct)).toEqual(oct);
  });
});
