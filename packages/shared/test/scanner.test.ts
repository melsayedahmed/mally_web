/**
 * Quant signals: each rule fires only when its threshold is met by the
 * recorded prices; missing data is reported, never turned into a signal; the
 * evidence rating states its reasons; past signals are recomputed with what
 * followed.
 */
import { describe, expect, it } from 'vitest';
import {
  INDICATOR_SETTINGS,
  type PriceBar,
  type PriceProvenance,
  liquidity,
  macd,
  pastSignals,
  rankSignals,
  rateSignal,
  scanBars,
  supportResistance,
} from '../src';

const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const bars = (closes: number[], volumes?: number[]): PriceBar[] => closes.map((close, i) => ({ date: day(i), close, volume: volumes ? volumes[i]! : null }));
const codes = (b: PriceBar[]) => scanBars(b).signals.map((s) => s.code);

const provenance = (over: Partial<PriceProvenance> = {}): PriceProvenance => ({
  source: 'provider',
  provider: 'mock',
  dataType: 'end_of_day',
  sourceTimestamp: day(59),
  fetchedAt: '2026-03-01T10:00:00Z',
  ageDays: 0,
  freshness: 'current',
  confidence: 'licensed_provider',
  ...over,
});

describe('signals from the latest prices', () => {
  it('RSI: a steady fall is oversold, a steady rise overbought, with the actual value and threshold', () => {
    const falling = bars(Array.from({ length: 30 }, (_, i) => 100 - i));
    const s = scanBars(falling).signals.find((x) => x.code === 'rsi_oversold')!;
    expect(s.direction).toBe('bullish');
    expect(s.indicators[0]!.name).toBe(`RSI (${INDICATOR_SETTINGS.rsi.period})`);
    expect(Number(s.indicators[0]!.value)).toBeLessThanOrEqual(INDICATOR_SETTINGS.rsi.low);
    expect(s.strength).toBeGreaterThanOrEqual(50);
    expect(codes(bars(Array.from({ length: 30 }, (_, i) => 100 + i)))).toContain('rsi_overbought');
  });

  it('MACD: fires on the price where the line crosses its signal line, not on the prices before or after', () => {
    const closes = [...Array.from({ length: 45 }, (_, i) => 100 - i * 0.5), ...Array.from({ length: 20 }, (_, i) => 78 + i * 1.5)];
    const series = bars(closes);
    let crossAt = -1;
    for (let i = 36; i < series.length; i++) {
      const now = macd(series.slice(0, i + 1));
      const before = macd(series.slice(0, i));
      if (now.available && before.available && before.value.histogram <= 0 && now.value.histogram > 0) {
        crossAt = i;
        break;
      }
    }
    expect(crossAt).toBeGreaterThan(0);
    expect(codes(series.slice(0, crossAt + 1))).toContain('macd_cross_up');
    expect(codes(series.slice(0, crossAt))).not.toContain('macd_cross_up');
    expect(codes(series.slice(0, crossAt + 2))).not.toContain('macd_cross_up');
  });

  it('a close beyond the resistance found before it is a breakout, once', () => {
    const base = Array.from({ length: 40 }, (_, i) => 100 + 4 * Math.sin(i / 2));
    const prior = bars(base);
    const level = supportResistance(prior);
    expect(level.available).toBe(true);
    const res = (level as { value: { resistance: { price: number } | null } }).value.resistance!;
    expect(prior.at(-1)!.close).toBeLessThanOrEqual(res.price);
    const broke = bars([...base, res.price * 1.02]);
    const s = scanBars(broke).signals.find((x) => x.code === 'resistance_breakout')!;
    expect(s).toBeDefined();
    expect(Number(s.indicators[0]!.value)).toBeCloseTo(res.price, 3);
    // Already above it on the previous price: no new breakout.
    expect(codes(bars([...base, res.price * 1.02, res.price * 1.03]))).not.toContain('resistance_breakout');
  });

  it('volume, OBV, MFI and liquidity need data that manual prices do not have: reported as unavailable, never as a signal', () => {
    const r = scanBars(bars(Array.from({ length: 60 }, (_, i) => 100 + (i % 5))));
    const missing = Object.fromEntries(r.unavailable.map((u) => [u.check, u.reason]));
    expect(missing).toMatchObject({ volume: 'no_volume', obv: 'no_volume' });
    expect(['no_volume', 'no_high_low']).toContain(missing.mfi);
    expect(r.signals.map((s) => s.code)).not.toEqual(expect.arrayContaining(['volume_spike']));
    expect(liquidity(bars(Array.from({ length: 30 }, () => 10)))).toMatchObject({ available: false, reason: 'no_volume' });
  });

  it('too few prices: every check says how many it needs, and nothing fires', () => {
    const r = scanBars(bars([10, 11, 12]));
    expect(r.signals).toEqual([]);
    expect(r.unavailable.find((u) => u.check === 'rsi')).toMatchObject({ reason: 'too_few_prices', needed: INDICATOR_SETTINGS.rsi.period + 1, have: 3 });
    expect(scanBars([]).signals).toEqual([]);
  });

  it('a volume spike with its ratio, and liquidity once 20 days have a volume', () => {
    const closes = Array.from({ length: 25 }, (_, i) => 50 + (i === 24 ? 2 : 0));
    const volumes = Array.from({ length: 25 }, (_, i) => (i === 24 ? 5000 : 1000));
    const s = scanBars(bars(closes, volumes)).signals.find((x) => x.code === 'volume_spike')!;
    expect(s).toMatchObject({ direction: 'bullish' });
    expect(s.indicators[0]!.value).toBe('5.00×');
    expect(liquidity(bars(closes, volumes))).toEqual({ available: true, value: { averageDailyValue: expect.any(Number), days: 20 } });
  });
});

describe('evidence quality', () => {
  const raw = scanBars(bars(Array.from({ length: 30 }, (_, i) => 100 - i))).signals[0]!;
  const ctx = { assetId: 7, asOf: day(29), observations: 200 };
  it('a licensed provider with fresh prices and ample history is strong evidence', () => {
    expect(rateSignal(raw, { ...ctx, provenance: provenance() })).toMatchObject({ quality: 'high', key: `7:${raw.code}:${day(29)}` });
  });
  it('manual prices are at most medium, aging too; a stale or missing price is weak; each says why', () => {
    const manual = rateSignal(raw, { ...ctx, provenance: provenance({ source: 'manual', provider: null, dataType: 'manual', confidence: 'user_entered' }) });
    expect(manual.quality).toBe('medium');
    expect(manual.limitations.join(' ')).toContain('أدخلتها بنفسك');
    expect(rateSignal(raw, { ...ctx, provenance: provenance({ freshness: 'aging' }) }).quality).toBe('medium');
    const stale = rateSignal(raw, { ...ctx, provenance: provenance({ freshness: 'stale' }) });
    expect(stale.quality).toBe('low');
    expect(stale.limitations.join(' ')).toContain('آخر سعر قديم');
    expect(rateSignal(raw, { ...ctx, provenance: null }).quality).toBe('low');
  });
  it('a history barely long enough is at most medium; every signal says it is not a forecast', () => {
    const thin = rateSignal(raw, { ...ctx, observations: raw.needs, provenance: provenance() });
    expect(thin.quality).toBe('medium');
    expect(thin.limitations.at(-1)).toContain('ليست توقعًا');
  });
  it('ranks by evidence first, then strength', () => {
    const list = rankSignals([
      { id: 'a', quality: 'medium' as const, strength: 99 },
      { id: 'b', quality: 'high' as const, strength: 51 },
      { id: 'c', quality: 'high' as const, strength: 80 },
      { id: 'd', quality: 'low' as const, strength: 100 },
    ]);
    expect(list.map((x) => x.id)).toEqual(['c', 'b', 'a', 'd']);
  });
});

describe('past signals', () => {
  it('are recomputed from the same prices, listed once per run, newest first, with what the price did since', () => {
    const closes = [...Array.from({ length: 30 }, (_, i) => 100 - i), ...Array.from({ length: 15 }, (_, i) => 71 + i * 2)];
    const series = bars(closes);
    const past = pastSignals(series);
    const oversold = past.filter((p) => p.code === 'rsi_oversold');
    expect(oversold.length).toBe(1);
    const o = oversold[0]!;
    expect(o.closeNow).toBe(closes.at(-1));
    expect(o.changePercent).toBeCloseTo(((closes.at(-1)! - o.closeThen) / o.closeThen) * 100, 2);
    expect(o.movedWithSignal).toBe(o.changePercent > 0);
    const dates = past.map((p) => p.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    // The latest price is today's scan, not history.
    expect(dates).not.toContain(series.at(-1)!.date);
  });
  it('nothing to look back on: none', () => {
    expect(pastSignals(bars([1, 2]))).toEqual([]);
  });
});
