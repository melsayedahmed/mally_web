/** Several price readings a day: one point per day for daily consumers, reading time, input rules. */
import { describe, expect, it } from 'vitest';
import { configureTimeZone, currentTime, dailyPoints, investmentPriceSchema, rsiSeries } from '../src';

describe('dailyPoints', () => {
  it("keeps each day's last reading, in order, and leaves daily data unchanged", () => {
    const pts = [
      { date: '2026-11-01', price: '1' },
      { date: '2026-11-02', price: '2' },
      { date: '2026-11-02', price: '3' },
      { date: '2026-11-02', price: '4' },
      { date: '2026-11-04', price: '5' },
    ];
    expect(dailyPoints(pts)).toEqual([pts[0], pts[3], pts[4]]);
    const daily = [pts[0]!, pts[1]!, pts[4]!];
    expect(dailyPoints(daily)).toEqual(daily);
    expect(dailyPoints([])).toEqual([]);
  });

  it('a daily indicator on collapsed readings equals the one on the daily closes', () => {
    const closes = Array.from({ length: 30 }, (_, i) => 50 + Math.sin(i / 3) * 4);
    const intraday = closes.flatMap((c, i) => {
      const date = `2026-10-${String(i + 1).padStart(2, '0')}`;
      return [
        { date, price: c + 3 },
        { date, price: c - 2 },
        { date, price: c },
      ];
    });
    expect(rsiSeries(dailyPoints(intraday).map((p) => p.price), 14)).toEqual(rsiSeries(closes, 14));
  });
});

describe('reading time', () => {
  it('currentTime is the application timezone time of day', () => {
    configureTimeZone('Africa/Cairo');
    // 2026-11-08 08:05 UTC = 10:05 in Cairo (UTC+2 in November).
    expect(currentTime(new Date('2026-11-08T08:05:40Z'))).toBe('10:05');
    expect(currentTime(new Date('2026-11-08T21:59:00Z'))).toBe('23:59');
  });

  it('the price input takes HH:MM or HH:MM:SS (zero seconds kept as HH:MM), an empty or missing time is the untimed day price, other forms are refused', () => {
    const base = { price: '82.5', priceDate: '2026-11-08' };
    expect(investmentPriceSchema.parse({ ...base, priceTime: '14:00' }).priceTime).toBe('14:00');
    expect(investmentPriceSchema.parse({ ...base, priceTime: '11:02:37' }).priceTime).toBe('11:02:37');
    expect(investmentPriceSchema.parse({ ...base, priceTime: '10:00:00' }).priceTime).toBe('10:00');
    expect(investmentPriceSchema.parse({ ...base, priceTime: '' }).priceTime).toBeNull();
    expect(investmentPriceSchema.parse(base).priceTime).toBeNull();
    for (const bad of ['24:00', '9:30', '10:00:60', '10:00:5', '10.30', 'x']) expect(investmentPriceSchema.safeParse({ ...base, priceTime: bad }).success, bad).toBe(false);
  });
});
