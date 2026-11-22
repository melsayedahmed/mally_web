import { describe, expect, it } from 'vitest';
import { chartSeries, relativeStrengthSeries, technicalSummary } from '../src';

const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
const rising = Array.from({ length: 220 }, (_, i) => ({ date: day(i), close: 10 + i * 0.05, volume: i === 219 ? 3000 : 1000 }));

describe('technical summary', () => {
  it('above its 200-session average, with today’s volume 3× the usual', () => {
    const s = technicalSummary(rising);
    expect(s.aboveSma200).toBe(true);
    expect(s.volumeRatio).toBe(3);
    expect(s.highVolume).toBe(true);
    expect(s.relativeStrength).toBeNull();
  });

  it('fewer than 200 sessions or no volume: not measured (null), never estimated', () => {
    const s = technicalSummary(rising.slice(0, 50).map((b) => ({ date: b.date, close: b.close })));
    expect(s.aboveSma200).toBeNull();
    expect(s.volumeRatio).toBeNull();
  });

  it('relative strength: the stock’s change minus the index’s over the last ~3 months of common days', () => {
    const index = rising.map((b, i) => ({ date: b.date, close: 1000 + i }));
    const s = technicalSummary(rising, index);
    expect(s.relativeStrength).not.toBeNull();
    expect(Number(s.relativeStrength!.difference)).toBeCloseTo(Number(s.relativeStrength!.stock) - Number(s.relativeStrength!.index), 2);
  });
});

describe('chart series', () => {
  it('relative strength is rebased to 100 on the first common day; days without an index close stay empty', () => {
    const bars = [
      { date: day(0), close: 10 },
      { date: day(1), close: 11 },
      { date: day(2), close: 12 },
    ];
    expect(relativeStrengthSeries(bars, [{ date: day(0), close: 100 }, { date: day(2), close: 100 }])).toEqual([100, null, 120]);
  });

  it('averages, RSI and MACD are null until they have enough sessions', () => {
    const c = chartSeries(rising, []);
    expect(c.sma20.slice(0, 19).every((v) => v === null)).toBe(true);
    expect(c.sma20[19]).not.toBeNull();
    expect(c.sma200[198]).toBeNull();
    expect(c.sma200[199]).not.toBeNull();
    expect(c.rsi.at(-1)).toBe(100);
    expect(c.macd.at(-1)).not.toBeNull();
  });
});
