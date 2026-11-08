/**
 * Investment Intelligence calculations: indicator values and their refusal to
 * guess, price provenance (nothing but a fresh real-time quote is ever live),
 * and a hypothetical buy measured on the concentration report's own base.
 */
import { describe, expect, it } from 'vitest';
import {
  type ConcentrationHolding,
  type PriceBar,
  type PricePoint,
  type ProposalImpact,
  addDays,
  concentrationReport,
  investmentProposalQuerySchema,
  macd,
  mfi,
  obv,
  portfolioFindings,
  priceProvenance,
  proposalImpact,
  rsi,
  sma,
  stockEvidence,
  stockIndicators,
  supportResistance,
  volumeSpike,
} from '../src';

const day = (i: number) => addDays('2026-01-01', i);
const barsOf = (closes: readonly number[], extra: (i: number) => Partial<PriceBar> = () => ({})): PriceBar[] => closes.map((close, i) => ({ date: day(i), close, ...extra(i) }));
const ramp = (n: number, step = 1) => Array.from({ length: n }, (_, i) => 100 + i * step);

describe('RSI', () => {
  it('matches the textbook 14-day example', () => {
    const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    const r = rsi(barsOf(closes));
    expect(r.available && r.value).toBeCloseTo(70.46, 0);
  });
  it('is 100 with only gains, 0 with only losses, 50 when flat', () => {
    expect(rsi(barsOf(ramp(20)))).toEqual({ available: true, value: 100 });
    expect(rsi(barsOf(ramp(20, -1)))).toEqual({ available: true, value: 0 });
    expect(rsi(barsOf(Array(20).fill(100)))).toEqual({ available: true, value: 50 });
  });
  it('says how much data is missing rather than guessing', () => {
    expect(rsi(barsOf(ramp(10)))).toEqual({ available: false, reason: 'too_few_prices', needed: 15, have: 10 });
  });
  it('refuses prices entered weeks apart', () => {
    const bars = ramp(20).map((close, i) => ({ date: day(i * 14), close }));
    expect(rsi(bars)).toEqual({ available: false, reason: 'irregular_prices' });
  });
  it('accepts weekends and short market closures', () => {
    const weekdays = Array.from({ length: 40 }, (_, i) => i).filter((i) => i % 7 !== 5 && i % 7 !== 6);
    expect(rsi(weekdays.map((i) => ({ date: day(i), close: 100 + i }))).available).toBe(true);
  });
});

describe('MACD and averages', () => {
  it('needs slow + signal - 1 closes and is positive on a steady rise', () => {
    expect(macd(barsOf(ramp(33)))).toMatchObject({ available: false, needed: 34, have: 33 });
    const m = macd(barsOf(ramp(60)));
    expect(m.available && m.value.macd).toBeGreaterThan(0);
  });
  it('is zero on a flat series', () => {
    expect(macd(barsOf(Array(40).fill(50)))).toEqual({ available: true, value: { macd: 0, signal: 0, histogram: 0 } });
  });
  it('averages the last closes', () => {
    expect(sma(barsOf(ramp(25)), 20)).toEqual({ available: true, value: 114.5 });
  });
});

describe('volume readings', () => {
  it('OBV adds volume on up days and subtracts on down days', () => {
    const closes = ramp(21);
    closes[20] = 90;
    const o = obv(barsOf(closes, () => ({ volume: 10 })));
    expect(o).toEqual({ available: true, value: { obv: 180, trend: 'rising' } });
  });
  it('manual prices have no volume, so OBV, MFI and spikes report that', () => {
    const bars = barsOf(ramp(40));
    expect(obv(bars)).toEqual({ available: false, reason: 'no_volume' });
    expect(mfi(bars)).toEqual({ available: false, reason: 'no_volume' });
    expect(volumeSpike(bars)).toEqual({ available: false, reason: 'no_volume' });
  });
  it('MFI reports a missing high / low instead of inventing one, and computes when they exist', () => {
    expect(mfi(barsOf(ramp(20), () => ({ volume: 5 })))).toEqual({ available: false, reason: 'no_high_low' });
    const full = barsOf(ramp(20), (i) => ({ volume: 5, high: 101 + i, low: 99 + i }));
    expect(mfi(full)).toEqual({ available: true, value: 100 });
  });
  it('flags a day at twice the prior average', () => {
    const bars = barsOf(ramp(21), (i) => ({ volume: i === 20 ? 200 : 100 }));
    expect(volumeSpike(bars)).toEqual({ available: true, value: { ratio: 2, spike: true } });
    expect(volumeSpike(barsOf(ramp(21), () => ({ volume: 100 })))).toEqual({ available: true, value: { ratio: 1, spike: false } });
  });
});

describe('support and resistance', () => {
  it('finds the nearest swing levels on each side of the last close', () => {
    const closes = [100, 95, 90, 95, 100, 105, 110, 105, 100, 95, 91, 95, 100, 105, 109, 105, 100, 102, 100, 101];
    const l = supportResistance(barsOf(closes));
    // Swing lows 90 and 91 group into one level; swing highs 110 and 109 into another.
    expect(l).toEqual({ available: true, value: { support: { price: 90.5, touches: 2 }, resistance: { price: 109.5, touches: 2 } } });
  });
  it('reports nothing on a line with no swings', () => {
    expect(supportResistance(barsOf(ramp(30)))).toEqual({ available: true, value: { support: null, resistance: null } });
  });
});

describe('price provenance', () => {
  const now = new Date('2026-06-10T10:00:00Z');
  const today = '2026-06-10';
  const point = (over: Partial<PricePoint>): PricePoint => ({ price: '10', date: today, source: 'provider', dataType: 'end_of_day', provider: 'x', retrievedAt: '2026-06-10T09:00:00Z', ...over });

  it('only a real-time quote stamped minutes ago is live', () => {
    const recent = '2026-06-10T09:55:00Z';
    expect(priceProvenance(point({ dataType: 'real_time' }), { marketTime: recent }, today, now).freshness).toBe('live');
    expect(priceProvenance(point({ dataType: 'real_time' }), { marketTime: '2026-06-10T09:00:00Z' }, today, now).freshness).toBe('current');
    expect(priceProvenance(point({ dataType: 'real_time' }), {}, today, now).freshness).toBe('current');
    for (const dataType of ['delayed', 'end_of_day'] as const) expect(priceProvenance(point({ dataType }), { marketTime: recent }, today, now).freshness).not.toBe('live');
    expect(priceProvenance(point({ source: 'manual', dataType: 'manual', provider: null, retrievedAt: null }), { marketTime: recent }, today, now).freshness).not.toBe('live');
  });
  it('a real-time label on an old quote is stale, with low confidence', () => {
    const p = priceProvenance(point({ dataType: 'real_time', date: '2026-06-01' }), { marketTime: '2026-06-10T09:59:00Z' }, today, now);
    expect(p).toMatchObject({ freshness: 'stale', confidence: 'low', ageDays: 9 });
  });
  it('keeps source, source time and arrival time apart', () => {
    expect(priceProvenance(point({}), { marketTime: '2026-06-10T08:00:00Z' }, today, now)).toMatchObject({ provider: 'x', sourceTimestamp: '2026-06-10T08:00:00Z', fetchedAt: '2026-06-10T09:00:00Z', confidence: 'licensed_provider' });
    expect(priceProvenance(point({ source: 'manual', dataType: 'manual', provider: null, retrievedAt: null }), { savedAt: '2026-06-09T20:00:00Z' }, today, now)).toMatchObject({ sourceTimestamp: today, fetchedAt: '2026-06-09T20:00:00Z', confidence: 'user_entered' });
  });
});

describe('evidence', () => {
  it('never tells the user to act or predicts a price', () => {
    const bars = barsOf(ramp(60), (i) => ({ volume: i === 59 ? 900 : 100 }));
    const provenance = priceProvenance({ price: '10', date: '2020-01-01', source: 'manual', dataType: 'manual', provider: null, retrievedAt: null }, {}, '2026-01-01', new Date());
    const text = stockEvidence(stockIndicators(bars), provenance, { unrealizedPercent: '-25.00' }).map((e) => e.text).join(' ');
    expect(text).not.toMatch(/اشترِ|بِع |توصية|سيرتفع|سينخفض|مضمون/);
    expect(stockEvidence(stockIndicators(bars), null, null)[0]?.code).toBe('no_price');
  });
});

const settings = { stockWarning: '25.00', stockHigh: '40.00', sectorWarning: '50.00' };
const held = (assetId: number, name: string, marketValue: string, over: Partial<ConcentrationHolding & { quantity: string }> = {}): ConcentrationHolding & { quantity: string } => ({
  assetId,
  name,
  symbol: null,
  sector: null,
  marketValue,
  costBasis: marketValue,
  priced: true,
  stale: false,
  priceDate: '2026-01-01',
  priceSource: 'manual',
  quantity: '100',
  ...over,
});
const buy = (over: Partial<Parameters<typeof proposalImpact>[3]> = {}) => ({ assetId: null, name: 'سهم جديد', quantity: '10', price: '100', fees: '0', ...over });

describe('proposed investment', () => {
  it('moves cash by the exact cost and the weights to the concentration report’s base', () => {
    const holdings = [held(1, 'أ', '6000.00'), held(2, 'ب', '2000.00')];
    const r: ProposalImpact = proposalImpact(holdings, '2000.00', settings, buy({ fees: '12.50' }));
    expect(r).toMatchObject({ gross: '1000.00', cost: '1012.50', cashAfter: '987.50', shortfall: '0.00', weightBefore: '0.00', averageCostAfter: '101.2500' });
    // Exactly what the report itself says for the same position.
    const report = concentrationReport([...holdings, held(-1, 'سهم جديد', '1000.00')], '987.50', settings);
    expect(r.weightAfter).toBe(report.items.find((i) => i.assetId === -1)!.weight);
  });
  it('adds to a held stock and blends its average cost', () => {
    const r = proposalImpact([held(1, 'أ', '1000.00', { costBasis: '800.00', quantity: '100' })], '5000.00', settings, buy({ assetId: 1, name: null, quantity: '100', price: '10' }));
    expect(r).toMatchObject({ gross: '1000.00', averageCostAfter: '9.0000', weightBefore: '16.67', weightAfter: '33.33' });
  });
  it('reports a shortfall without assuming money, and a newly crossed limit', () => {
    const r = proposalImpact([held(1, 'أ', '1000.00')], '500.00', settings, buy({ quantity: '50', price: '100' }));
    expect(r.shortfall).toBe('4500.00');
    expect(r.cashAfter).toBe('-4500.00');
    expect(r.newBreaches.some((b) => b.key === '-1' && b.scope === 'stock')).toBe(true);
    expect(r.levelAfter).toBe('high');
  });
  it('does not repeat a limit that is already crossed', () => {
    const r = proposalImpact([held(1, 'أ', '9000.00')], '1000.00', settings, buy({ quantity: '1', price: '1' }));
    expect(r.newBreaches.filter((b) => b.key === '1')).toEqual([]);
  });
  it('values a held stock with no price at the proposed price', () => {
    const r = proposalImpact([held(1, 'أ', '500.00', { priced: false, quantity: '50' })], '1000.00', settings, buy({ assetId: 1, name: null, quantity: '10', price: '20' }));
    expect(r.after.find((i) => i.assetId === 1)?.value).toBe('1200.00');
  });
  it('accepts a held stock or a new name, not both or neither', () => {
    const base = { quantity: '1', price: '1' };
    expect(investmentProposalQuerySchema.safeParse({ ...base, assetId: '3' }).success).toBe(true);
    expect(investmentProposalQuerySchema.safeParse({ ...base, name: 'س' }).success).toBe(true);
    expect(investmentProposalQuerySchema.safeParse(base).success).toBe(false);
    expect(investmentProposalQuerySchema.safeParse({ ...base, assetId: '3', name: 'س' }).success).toBe(false);
    expect(investmentProposalQuerySchema.safeParse({ assetId: '3', quantity: '-1', price: '1' }).success).toBe(false);
  });
});

describe('findings', () => {
  it('come from the concentration report and the recorded cash', () => {
    const report = concentrationReport([held(1, 'أ', '9000.00'), held(2, 'ب', '500.00', { stale: true }), held(3, 'ج', '100.00', { priced: false })], '500.00', settings);
    const codes = portfolioFindings('-1.00', report).map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['negative_cash', 'unpriced', 'stale_prices', 'stock_concentration']));
    expect(portfolioFindings('1.00', concentrationReport([held(1, 'أ', '10.00')], '90.00', settings))).toEqual([]);
  });
});
