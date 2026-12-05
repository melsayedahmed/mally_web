/**
 * Item 6 (2026-12): a period that starts from a tiny balance. The real case: a year ago the portfolio held 167.29 EGP
 * (cash, no stocks) and ~144k EGP was deposited during the year, most of it late; the year's time-weighted return
 * showed about +33% while the money lost value. These scenarios reproduce that shape with round numbers and check the
 * money view (gain on peak capital), the small-start flag, and that ordinary periods are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { type PerformancePoint, periodReturn, moneyWeightedReturn } from '../src';

const pt = (date: string, value: string, netInvested: string): PerformancePoint => ({ date, value, netInvested }) as PerformancePoint;

describe('a year that starts from 167 EGP', () => {
  // 167.29 at the start; +67% on that tiny base; 7,000 added; flat; 100,000 added; then −20% on everything.
  const series: PerformancePoint[] = [
    pt('2025-01-10', '9000.00', '9000.00'),
    pt('2025-12-04', '167.29', '1621.67'),
    pt('2026-02-26', '280.00', '1621.67'),
    pt('2026-03-01', '7280.00', '8621.67'),
    pt('2026-06-30', '7280.00', '8621.67'),
    pt('2026-10-01', '107280.00', '108621.67'),
    pt('2026-12-04', '85824.00', '108621.67'),
  ];
  const r = periodReturn(series, '2025-12-04', '2026-12-04');

  it('the time-weighted return chains +67% on 167 EGP with −20% on 107k: positive, though the money lost', () => {
    expect(r.twr).toBe('33.90');
    expect(r.gain).toBe('-21343.29');
  });

  it('the return on invested capital is the loss over the most money that was in: about −20%', () => {
    expect(r).toMatchObject({ startValue: '167.29', deposits: '107000.00', withdrawals: '0.00', peakCapital: '107167.29', capitalReturn: '-19.92' });
  });

  it('flags the small start and measures the time-weighted return from the first day the value reached 10% of the capital', () => {
    expect(r.smallStart).toEqual({ threshold: '10716.73', startValue: '167.29', adjustedBaselineDate: '2026-10-01', adjustedTwr: '-20.00' });
  });

  it('the money-weighted return (XIRR) agrees in sign with the capital return, not with the TWR', () => {
    const m = moneyWeightedReturn(series, '2025-12-04', '2026-12-04');
    expect(m.available).toBe(true);
    if (m.available) expect(Number(m.period)).toBeLessThan(0);
  });

  it('a configurable minimum of 0 still flags by the 10% rule; a higher minimum moves the baseline later', () => {
    expect(periodReturn(series, '2025-12-04', '2026-12-04', { minStart: '0' }).smallStart).toBeNull();
    expect(periodReturn(series, '2025-12-04', '2026-12-04', { minStart: '200000' }).smallStart).toMatchObject({ threshold: '200000.00', adjustedBaselineDate: null, adjustedTwr: null });
  });
});

describe('ordinary periods are unchanged', () => {
  it('a portfolio with a large start: no flag; the TWR is as before; capital return = gain ÷ start + net added', () => {
    const series = [pt('2026-01-01', '100000.00', '100000.00'), pt('2026-06-01', '105000.00', '100000.00'), pt('2026-07-01', '111000.00', '105000.00'), pt('2026-12-01', '110000.00', '105000.00')];
    const r = periodReturn(series, '2026-01-01', '2026-12-01');
    expect(r.smallStart).toBeNull();
    // (105000 / 100000) × (111000 / 110000) × (110000 / 111000) − 1
    expect(r.twr).toBe('5.00');
    expect(r).toMatchObject({ gain: '5000.00', peakCapital: '105000.00', capitalReturn: '4.76', deposits: '5000.00' });
  });

  it('since inception, the capital return is the total gain over the most net capital ever in (withdrawals counted once)', () => {
    const series = [pt('2026-01-01', '1000.00', '1000.00'), pt('2026-02-01', '21000.00', '21000.00'), pt('2026-03-01', '11500.00', '11000.00'), pt('2026-04-01', '21800.00', '21000.00')];
    const r = periodReturn(series, null, '2026-04-01');
    expect(r).toMatchObject({ startsAtInception: true, deposits: '31000.00', withdrawals: '10000.00', peakCapital: '21000.00', gain: '800.00', capitalReturn: '3.81' });
    // The first deposit (1,000) is under 10% of the 21,000 peak: flagged, and measured again from 1 Feb.
    expect(r.smallStart).toEqual({ threshold: '2100.00', startValue: '1000.00', adjustedBaselineDate: '2026-02-01', adjustedTwr: '3.81' });
  });
});
