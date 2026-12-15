/** «يوم بالثانية»: a day's readings played back to the second — the state at a moment uses only readings up to it. Illustrative numbers. */
import { intradaySessions } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { type ReplayPoint, clockOf, dayAt, secondsOf } from '../src/features/investments/day-replay';

describe('day replay', () => {
  it('reads times to the second and writes them back', () => {
    expect(secondsOf('10:00')).toBe(36000);
    expect(secondsOf('11:02:37')).toBe(39757);
    expect(clockOf(39757)).toBe('11:02:37');
    expect(clockOf(52200.4)).toBe('14:30:00');
  });

  it('at a moment: the last reading so far, the change from the previous close and from the first reading, high and low so far', () => {
    const [prev, day] = intradaySessions([
      { date: '2026-12-13', time: null, price: '100' },
      { date: '2026-12-14', time: '10:00:15', price: '101' },
      { date: '2026-12-14', time: '10:00:45', price: '103' },
      { date: '2026-12-14', time: '10:01', price: '99' },
      { date: '2026-12-14', time: null, price: '102' },
    ]);
    expect(day!.readings.map((r) => r.time)).toEqual(['10:00:15', '10:00:45', '10:01', '14:30']);
    const points: ReplayPoint[] = day!.readings.map((r) => ({ ...r, sec: secondsOf(r.time), value: Number(r.price) }));
    const prevClose = Number(prev!.close);

    // Before the first reading: nothing is shown yet (no price is invented).
    expect(dayAt(points, secondsOf('10:00:14'), prevClose)).toMatchObject({ last: null, high: null, low: null, fromPrev: null, fromFirst: null });
    // 10:00:50: the 10:00:45 reading holds.
    const a = dayAt(points, secondsOf('10:00:50'), prevClose);
    expect(a.last?.time).toBe('10:00:45');
    expect(a.seen).toHaveLength(2);
    expect([a.high, a.low]).toEqual([103, 101]);
    expect(a.fromPrev?.points).toBe(3);
    expect(a.fromPrev?.percent).toBeCloseTo(3);
    expect(a.fromFirst?.percent).toBeCloseTo(1.98, 2);
    // The whole day: the close is the last price; the low of 99 at 10:01 is kept.
    const end = dayAt(points, secondsOf('14:30'), prevClose);
    expect(end.last).toMatchObject({ time: '14:30', official: true, value: 102 });
    expect([end.high, end.low]).toEqual([103, 99]);
    // No previous session: no change from it.
    expect(dayAt(points, secondsOf('14:30'), null).fromPrev).toBeNull();
  });
});
