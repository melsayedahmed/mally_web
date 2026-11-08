/**
 * Investment Decision Intelligence (pure): every decision category from realistic daily series,
 * targets and partial-exit quantities within the holding, stop-loss and trailing stops, stale and
 * insufficient data, and which decision changes notify. Illustrative series only.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXIT_RULES,
  type DecisionInput,
  type ExitRules,
  type PriceBar,
  type PriceProvenance,
  decisionSummary,
  exitRulesSchema,
  holdingDecision,
  materialChange,
  stockIndicators,
  targetQuantities,
} from '../src';

const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const series = (f: (i: number) => number, n = 80): PriceBar[] => Array.from({ length: n }, (_, i) => ({ date: day(i), close: Number(f(i).toFixed(2)) }));
const range = (i: number) => 60 + 5 * Math.sin(i / 4);
const up = (i: number) => 50 + i * 0.25 + 3 * Math.sin(i / 3);
const down = (i: number) => 90 - i * 0.4 + 2 * Math.sin(i / 3 + 4);
const prov = (freshness: PriceProvenance['freshness'] = 'current'): PriceProvenance => ({
  source: 'manual',
  provider: null,
  dataType: 'manual',
  sourceTimestamp: '',
  fetchedAt: null,
  ageDays: freshness === 'stale' ? 40 : 0,
  freshness,
  confidence: freshness === 'stale' ? 'low' : 'user_entered',
});

interface Opts {
  cost: string;
  price?: number;
  quantity?: string;
  rules?: ExitRules;
  freshness?: PriceProvenance['freshness'];
  weight?: string;
  concentration?: DecisionInput['concentration'];
}

function decide(bars: PriceBar[], o: Opts) {
  const p = o.price ?? bars.at(-1)!.close;
  const b = o.price === undefined ? bars : [...bars.slice(0, -1), { ...bars.at(-1)!, close: p }];
  return holdingDecision({
    assetId: 1,
    name: 'سهم',
    symbol: 'TSTD',
    quantity: o.quantity ?? '10',
    averageCost: o.cost,
    unrealized: '0.00',
    unrealizedPercent: ((p / Number(o.cost) - 1) * 100).toFixed(2),
    weight: o.weight ?? '10.00',
    concentration: o.concentration ?? null,
    concentrationHigh: '40.00',
    price: p.toFixed(4),
    priceDate: b.at(-1)!.date,
    priceTime: '14:00',
    provenance: prov(o.freshness),
    bars: b,
    indicators: stockIndicators(b),
    bullishSignals: [],
    bearishSignals: [],
    stepStdev: '1.50',
    annualVolatility: '24.00',
    openedOn: null,
    rules: o.rules ?? DEFAULT_EXIT_RULES,
    decidedAt: '2026-11-08T10:00:00.000Z',
  });
}
const noTrailing = { ...DEFAULT_EXIT_RULES, trailingStopPercent: null };

describe('decision categories', () => {
  it('HOLD: no exit evidence, with the conditions that would change it', () => {
    const r = decide(series(range), { cost: '40.00' });
    expect(r.decision).toBe('hold');
    expect(r.action).toMatchObject({ kind: 'none', quantity: '0' });
    expect(r.invalidation.map((x) => x.code)).toEqual(expect.arrayContaining(['close_below_stop', 'below_max_loss', 'reaches_target']));
    expect(r.priceTime).toBe('14:00');
    expect(r.decidedAt).toBe('2026-11-08T10:00:00.000Z');
  });

  it('HOLD_WITH_CAUTION: overbought in a strong rise; one indicator alone never makes it a sell', () => {
    const r = decide(series(up), { cost: '40.00' });
    expect(r.decision).toBe('hold_with_caution');
    expect(r.reasons).toContain('overbought');
    expect(r.evidence.find((e) => e.key === 'rsi')?.code).toBe('overbought');
  });

  it('PARTIAL_TAKE_PROFIT: the price touches target 1 (a resistance); the quantity follows your rule', () => {
    const r = decide(series(range), { cost: '40.00', price: 66 });
    expect(r.decision).toBe('partial_take_profit');
    expect(r.reasons[0]).toBe('target_reached');
    expect(r.targets[0]).toMatchObject({ n: 1, method: 'resistance', reached: true, exitPercent: 25, exitQuantity: '2' });
    expect(r.action).toMatchObject({ kind: 'partial', quantity: '2', percentOfHolding: '20.00' });
    expect(Number(r.targets[0]!.returnFromCost)).toBeGreaterThan(0);
  });

  it('SELL: a confirmed downtrend with falling momentum and nothing bullish', () => {
    const r = decide(series(down), { cost: '30.00', rules: noTrailing });
    expect(r.decision).toBe('sell');
    expect(r.bullish).toBe(0);
    expect(r.bearish).toBeGreaterThanOrEqual(3);
    expect(r.action).toMatchObject({ kind: 'full', quantity: '10' });
  });

  it('STOP_LOSS: your maximum loss from cost, and the trailing stop that protects a profit', () => {
    const loss = decide(series(down), { cost: '80.00' });
    expect(loss).toMatchObject({ decision: 'stop_loss', reasons: ['max_loss_hit'] });
    expect(loss.maxLossStop).toMatchObject({ price: '68.0000', triggered: true, method: 'max_loss' });
    const trail = decide(series(up), { cost: '30.00', price: 62 });
    expect(trail.decision).toBe('stop_loss');
    expect(trail.reasons[0]).toBe('trailing_stop_hit');
    expect(trail.trailing).toMatchObject({ active: true, triggered: true });
    expect(Number(trail.trailing!.price)).toBeCloseTo(Number(trail.trailing!.peak) * 0.9, 3);
    // Off in your rules: no trailing stop at all.
    expect(decide(series(up), { cost: '30.00', price: 62, rules: noTrailing }).trailing).toBeNull();
  });

  it('WAIT_FOR_DATA: no price, a stale price, too few or sparse closes; no target is invented', () => {
    const few = decide(series(up, 20), { cost: '40.00' });
    expect(few).toMatchObject({ decision: 'wait_for_data', reasons: ['too_few_prices'], targets: [], targetsGap: 'too_few_prices', confidence: 'low', dataQuality: 'poor' });
    expect(few.invalidation[0]).toMatchObject({ code: 'more_prices', count: 15 });
    expect(decide(series(range), { cost: '40.00', freshness: 'stale' })).toMatchObject({ decision: 'wait_for_data', reasons: ['stale_price'] });
    const sparse = series(range).map((b, i) => ({ ...b, date: day(i * 10) }));
    expect(decide(sparse, { cost: '40.00' }).reasons).toEqual(['irregular_prices']);
    const none = holdingDecision({
      assetId: 1, name: 'x', symbol: null, quantity: '5', averageCost: '10', unrealized: null, unrealizedPercent: null, weight: null, concentration: null, concentrationHigh: '40',
      price: null, priceDate: null, priceTime: null, provenance: null, bars: [], indicators: stockIndicators([]), bullishSignals: [], bearishSignals: [],
      stepStdev: null, annualVolatility: null, openedOn: null, rules: DEFAULT_EXIT_RULES, decidedAt: '',
    });
    expect(none).toMatchObject({ decision: 'wait_for_data', reasons: ['no_price'], targets: [] });
  });

  it('a stale price never triggers a stop, even below your maximum loss', () => {
    expect(decide(series(down), { cost: '80.00', freshness: 'stale' }).decision).toBe('wait_for_data');
  });
});

describe('targets and quantities', () => {
  it('targets rise in order, the third only from structure, each with its distance from the price', () => {
    const r = decide(series(down), { cost: '30.00', rules: noTrailing });
    expect(r.targets.map((t) => t.n)).toEqual([1, 2, 3]);
    const prices = r.targets.map((t) => Number(t.price));
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
    expect(r.targets.every((t) => t.method !== 'volatility')).toBe(true);
    for (const t of r.targets) expect(Number(t.distancePercent)).toBeCloseTo(((Number(t.price) - Number(r.price)) / Number(r.price)) * 100, 1);
    // A stock at new highs has no structure above: at most two volatility ranges, never a third target.
    const rising = decide(series(up), { cost: '40.00' });
    expect(rising.targets.length).toBeLessThanOrEqual(2);
    expect(rising.targets.every((t) => t.method === 'volatility')).toBe(true);
  });

  it('suggested quantities are whole shares and never more than the holding', () => {
    expect(targetQuantities('10', [25, 25, 25]).map(String)).toEqual(['2', '2', '2']);
    expect(targetQuantities('3', [50, 50, 50]).map(String)).toEqual(['1', '1', '1']);
    expect(targetQuantities('2', [60, 60, 0]).map(String)).toEqual(['1', '1', '0']);
    expect(targetQuantities('0.5', [25, 25, 25]).map(String)).toEqual(['0.5', '0', '0']);
    for (const q of ['1', '7', '13.5', '100']) {
      const total = targetQuantities(q, [40, 40, 20]).reduce((a, b) => a + Number(b), 0);
      expect(total).toBeLessThanOrEqual(Number(q));
    }
    expect(Number(decide(series(range), { cost: '40.00', price: 66, quantity: '1' }).action.quantity)).toBeLessThanOrEqual(1);
  });

  it('a concentrated position in profit is trimmed back to your high limit, not sold whole', () => {
    const r = decide(series(range), { cost: '40.00', weight: '50.00', concentration: 'high', quantity: '100' });
    expect(r.decision).toBe('partial_take_profit');
    expect(r.reasons[0]).toBe('trim_concentration');
    expect(r.action.quantity).toBe('20');
  });
});

describe('rules, monitoring and summary', () => {
  it('the rules: exits sum to at most 100%, percents in range, an empty trailing stop is off', () => {
    const ok = exitRulesSchema.parse({ target1Exit: 30, target2Exit: 30, target3Exit: 40, stopLossPercent: '12', trailingStopPercent: '', trailingActivationPercent: '20' });
    expect(ok).toMatchObject({ stopLossPercent: '12.00', trailingStopPercent: null, trailingActivationPercent: '20.00' });
    expect(exitRulesSchema.safeParse({ ...ok, target3Exit: 41 }).success).toBe(false);
    expect(exitRulesSchema.safeParse({ ...ok, stopLossPercent: '95' }).success).toBe(false);
    expect(exitRulesSchema.safeParse({ ...ok, target1Exit: 10.5 }).success).toBe(false);
  });

  it('only a move into or out of an exit decision is material; the first evaluation is a baseline', () => {
    expect(materialChange(null, 'stop_loss')).toBe(false);
    expect(materialChange('hold', 'hold')).toBe(false);
    expect(materialChange('hold', 'hold_with_caution')).toBe(false);
    expect(materialChange('hold', 'wait_for_data')).toBe(false);
    expect(materialChange('hold', 'partial_take_profit')).toBe(true);
    expect(materialChange('stop_loss', 'hold')).toBe(true);
    expect(materialChange('hold_with_caution', 'sell')).toBe(true);
  });

  it('the summary counts each decision and lists the urgent ones first', () => {
    const rows = [decide(series(range), { cost: '40.00' }), decide(series(down), { cost: '80.00' }), decide(series(range), { cost: '40.00', price: 66 })];
    const s = decisionSummary(rows, '30000.00', '40000.00');
    expect(s.counts).toMatchObject({ hold: 1, stop_loss: 1, partial_take_profit: 1 });
    expect(s.attention.map((a) => a.decision)).toEqual(['stop_loss', 'partial_take_profit']);
    expect(s.exposure).toBe('75.00');
    expect(s.approachingTargets).toBeGreaterThanOrEqual(1);
    expect(s.stopWarnings).toBeGreaterThanOrEqual(1);
  });
});
