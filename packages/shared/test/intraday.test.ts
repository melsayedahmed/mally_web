/** Intraday sessions: readings by day and hour, the untimed price as the 14:30 close, no day invented. */
import { describe, expect, it } from 'vitest';
import { intradaySessions, priceInstant } from '../src';

describe('intradaySessions', () => {
  it('groups by session and hour, puts the close last, and leaves days without prices out', () => {
    const s = intradaySessions([
      { date: '2026-11-19', time: '11:40', price: '10.30' },
      { date: '2026-11-19', time: null, price: '10.50' },
      { date: '2026-11-19', time: '10:05', price: '10.00' },
      { date: '2026-11-19', time: '11:05', price: '10.20' },
      { date: '2026-11-19', time: '14:10', price: '10.40' },
      // Thursday 20th recorded; Friday / Saturday (weekend) and Sunday 23rd (holiday) not: absent, not filled.
      { date: '2026-11-24', time: null, price: '10.60' },
      { date: '2026-11-20', time: '10:00', price: '10.45' },
    ]);
    expect(s.map((x) => [x.date, x.close, x.closeOnly, x.readings.length])).toEqual([
      ['2026-11-19', '10.5', false, 5],
      ['2026-11-20', null, false, 1],
      ['2026-11-24', '10.6', true, 1],
    ]);
    expect(s[0]!.readings.map((r) => `${r.time}${r.official ? '*' : ''}`)).toEqual(['10:05', '11:05', '11:40', '14:10', '14:30*']);
    expect(s[0]!.hourly).toEqual([
      { hour: '10:00', open: '10', high: '10', low: '10', close: '10', count: 1 },
      { hour: '11:00', open: '10.2', high: '10.3', low: '10.2', close: '10.3', count: 2 },
      { hour: '14:00', open: '10.4', high: '10.5', low: '10.4', close: '10.5', count: 2 },
    ]);
  });

  it('orders prices by their instant with the untimed close at 14:30', () => {
    const list = [
      { priceDate: '2026-11-19', priceTime: null },
      { priceDate: '2026-11-19', priceTime: '14:00' },
      { priceDate: '2026-11-19', priceTime: '10:00' },
      { priceDate: '2026-11-18', priceTime: '15:00' },
    ].sort((a, b) => priceInstant(a).localeCompare(priceInstant(b)));
    expect(list.map((p) => `${p.priceDate} ${p.priceTime ?? 'close'}`)).toEqual(['2026-11-18 15:00', '2026-11-19 10:00', '2026-11-19 14:00', '2026-11-19 close']);
  });
});
