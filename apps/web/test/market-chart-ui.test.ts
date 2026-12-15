/** «السعر»: the chart drawn the way investment apps draw it — every reading of a day at its time, 5 days, and daily closes. Illustrative numbers. */
import { intradaySessions } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { marketChartView, marketDays } from '../src/features/investments/market-chart';
import { secondsOf } from '../src/features/investments/day-replay';

const sessions = intradaySessions([
  { date: '2026-12-10', time: null, price: '95' },
  { date: '2026-12-13', time: null, price: '100' },
  { date: '2026-12-14', time: '10:05', price: '101' },
  { date: '2026-12-14', time: '11:20:30', price: '99.5' },
  { date: '2026-12-14', time: '13:00', price: '103' },
]);
const daily = [
  { date: '2026-11-01', value: 80 },
  { date: '2026-12-10', value: 95 },
  { date: '2026-12-13', value: 100 },
  { date: '2026-12-14', value: 103 },
];
const opts = { openTime: '10:00', closeTime: '14:30', now: '2026-12-14' };

describe('market chart', () => {
  it('lists every day with a reading or a close', () => {
    expect(marketDays(sessions, daily)).toEqual(['2026-11-01', '2026-12-10', '2026-12-13', '2026-12-14']);
  });

  it('يوم: every reading of the day at its own time, against the previous close', () => {
    const v = marketChartView('1d', sessions, daily, { ...opts, day: null });
    expect(v.points.map((p) => [p.time, p.value])).toEqual([
      ['10:05', 101],
      ['11:20:30', 99.5],
      ['13:00', 103],
    ]);
    expect(v.points[1]!.pos).toBe(secondsOf('11:20:30'));
    expect(v.baseline).toBe(100);
    expect(v.domain).toEqual([secondsOf('10:00'), secondsOf('14:30')]);
    expect(v.ticks.map((t) => t.label)).toEqual(['10:00', '11:00', '12:00', '13:00', '14:00']);
  });

  it('يوم: a day with its close only is one point at the closing time; a reading after the close widens the axis', () => {
    const v = marketChartView('1d', sessions, daily, { ...opts, day: '2026-12-13' });
    expect(v.points).toEqual([{ pos: secondsOf('14:30'), value: 100, date: '2026-12-13', time: '14:30' }]);
    expect(v.baseline).toBe(95);
    const late = intradaySessions([{ date: '2026-12-14', time: '16:35', price: '10' }]);
    expect(marketChartView('1d', late, [], { ...opts, day: null }).domain[1]).toBe(secondsOf('16:35'));
    expect(marketChartView('1d', sessions, daily, { ...opts, day: '2026-12-01' }).points).toEqual([]);
  });

  it('5 أيام: the last days side by side, each with its readings in order', () => {
    const v = marketChartView('5d', sessions, daily, { ...opts, day: null });
    expect(v.points.map((p) => p.date)).toEqual(['2026-11-01', '2026-12-10', '2026-12-13', '2026-12-14', '2026-12-14', '2026-12-14']);
    expect(v.points.every((p, i, a) => i === 0 || p.pos > a[i - 1]!.pos)).toBe(true);
    expect(v.baseline).toBeNull();
    expect(v.domain).toEqual([0, 4]);
  });

  it('شهر and longer: one close a day, the change measured from the close before the range', () => {
    const m = marketChartView('1m', sessions, daily, { ...opts, day: null });
    expect(m.points.map((p) => [p.date, p.value])).toEqual([
      ['2026-12-10', 95],
      ['2026-12-13', 100],
      ['2026-12-14', 103],
    ]);
    expect(m.baseline).toBe(80);
    const all = marketChartView('all', sessions, daily, { ...opts, day: null });
    expect(all.points).toHaveLength(4);
    expect(all.baseline).toBe(80);
  });
});
