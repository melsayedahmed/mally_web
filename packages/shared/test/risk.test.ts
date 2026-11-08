import { describe, expect, it } from 'vitest';
import {
  MIN_SCORE_COVERAGE,
  RISK_FACTOR_WEIGHTS,
  type RiskScoreInput,
  concentrationScale,
  currentDrawdown,
  drawdownScale,
  freshnessScale,
  holdingRisk,
  levelOf,
  portfolioRiskScore,
  positionSize,
  recoveryNeeded,
  riskReward,
  sectorScale,
  seriesDrawdown,
  stopLossPlan,
  stressScenario,
  takeProfitPlan,
  volatilityScale,
  volatilityStops,
} from '../src';

const settings = { stockWarning: '20.00', stockHigh: '30.00', sectorWarning: '40.00' };
const noVol = { available: false, reason: 'too_few' as const, observations: 0, medianGapDays: null, stepStdev: null, annualized: null };
const noDd = { available: false, reason: 'too_few' as const, percent: null, peakDate: null, troughDate: null, recoveryDate: null, observations: 0 };
const base: RiskScoreInput = {
  openHoldings: 2,
  pricedHoldings: 2,
  settings,
  largest: { name: 'A', weight: '25.00' },
  sector: { complete: false, largest: null },
  unreliableWeight: '0.00',
  volatility: noVol,
  drawdown: noDd,
  technical: { stocksValue: '1000.00', assessedValue: '0.00', bearishValue: '0.00', bearishHoldings: 0 },
  liquidity: { days: [null, null], worst: null },
};

describe('weights and scales', () => {
  it('weights sum to 100', () => {
    expect(Object.values(RISK_FACTOR_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });
  it('concentration follows your own limits: 40 at the warning limit, 70 at the high limit, 100 at 100%', () => {
    expect(concentrationScale(0, 20, 30)).toBe(0);
    expect(concentrationScale(20, 20, 30)).toBe(40);
    expect(concentrationScale(25, 20, 30)).toBe(55);
    expect(concentrationScale(30, 20, 30)).toBe(70);
    expect(concentrationScale(100, 20, 30)).toBe(100);
  });
  it('sector, volatility, drawdown and freshness scales are capped at 100', () => {
    expect(sectorScale(40, 40)).toBe(50);
    expect(sectorScale(100, 40)).toBe(100);
    expect(volatilityScale(30)).toBe(50);
    expect(volatilityScale(120)).toBe(100);
    expect(drawdownScale(-20)).toBe(50);
    expect(drawdownScale(-80)).toBe(100);
    expect(freshnessScale(25)).toBe(50);
    expect(freshnessScale(75)).toBe(100);
  });
  it('levels by band', () => {
    expect([0, 24, 25, 49, 50, 74, 75, 100].map(levelOf)).toEqual(['low', 'low', 'moderate', 'moderate', 'high', 'high', 'critical', 'critical']);
  });
});

describe('portfolio score', () => {
  it('missing data is not zero risk: below 60% coverage there is no score or level', () => {
    const s = portfolioRiskScore(base);
    expect(s.coverage).toBe(40); // concentration 25 + freshness 15
    expect(s.coverage).toBeLessThan(MIN_SCORE_COVERAGE);
    expect(s).toMatchObject({ score: null, level: 'insufficient' });
    expect(s.partial).not.toBeNull();
    const missing = s.factors.filter((f) => !f.available).map((f) => [f.key, f.missing]);
    expect(missing).toEqual([
      ['sector', 'sectors_unclassified'],
      ['volatility', 'too_few_values'],
      ['drawdown', 'too_few_values'],
      ['technical', 'too_few_prices'],
      ['liquidity', 'no_volume'],
    ]);
  });

  it('a weighted average of the factors with data, reproducible', () => {
    const input: RiskScoreInput = {
      ...base,
      volatility: { ...noVol, available: true, reason: null, observations: 30, annualized: '30.00', stepStdev: '1.89' },
      drawdown: { ...noDd, available: true, reason: null, percent: '-10.00', observations: 30 },
      technical: { stocksValue: '1000.00', assessedValue: '1000.00', bearishValue: '500.00', bearishHoldings: 1 },
    };
    const s = portfolioRiskScore(input);
    // concentration 55 (25w), volatility 50 (20w), drawdown 25 (15w), freshness 0 (15w), technical 50 (10w)
    const contributions = { concentration: 13.8, volatility: 10, drawdown: 3.8, freshness: 0, technical: 5 };
    for (const [k, v] of Object.entries(contributions)) expect(s.factors.find((f) => f.key === k)!.contribution).toBe(v);
    expect(s.coverage).toBe(85);
    expect(s.score).toBe(Number(((32.6 / 85) * 100).toFixed(0)));
    expect(s.level).toBe('moderate');
    expect(portfolioRiskScore(input)).toEqual(s);
  });

  it('drawdown from fewer than 5 recorded steps does not count; no holdings gives no score', () => {
    const s = portfolioRiskScore({ ...base, drawdown: { ...noDd, available: true, reason: null, percent: '-30.00', observations: 3 } });
    expect(s.factors.find((f) => f.key === 'drawdown')!.available).toBe(false);
    const empty = portfolioRiskScore({ ...base, openHoldings: 0, pricedHoldings: 0, largest: null, unreliableWeight: null });
    expect(empty).toMatchObject({ score: null, level: 'insufficient', coverage: 0, partial: null });
    expect(empty.factors.every((f) => f.missing === 'no_holdings')).toBe(true);
  });

  it('liquidity counts only when every priced holding has volume', () => {
    const partial = portfolioRiskScore({ ...base, liquidity: { days: [2, null], worst: { name: 'A', days: 2 } } });
    expect(partial.factors.find((f) => f.key === 'liquidity')!.available).toBe(false);
    const full = portfolioRiskScore({ ...base, liquidity: { days: [2, 10], worst: { name: 'B', days: 10 } } });
    expect(full.factors.find((f) => f.key === 'liquidity')).toMatchObject({ available: true, score: 50 });
  });
});

describe('holding risk', () => {
  const h = { priced: true, weight: '10.00', level: null, unrealizedPercent: '5.00', freshness: 'current' as const, bearishSignals: 0, annualVolatility: null, maxDrawdown: null };
  it('low with nothing found; no price is insufficient, never low', () => {
    expect(holdingRisk(h)).toMatchObject({ level: 'low', points: 0, flags: [] });
    expect(holdingRisk({ ...h, priced: false }).level).toBe('insufficient');
  });
  it('adds points per finding', () => {
    expect(holdingRisk({ ...h, unrealizedPercent: '-10.00' }).level).toBe('moderate');
    expect(holdingRisk({ ...h, unrealizedPercent: '-20.00' }).level).toBe('high');
    expect(holdingRisk({ ...h, level: 'high', unrealizedPercent: '-25.00' })).toMatchObject({ level: 'critical', points: 4 });
    expect(holdingRisk({ ...h, freshness: 'stale', bearishSignals: 2, annualVolatility: '55.00' }).flags.map((f) => f.code)).toEqual(['bearish_signals', 'large_moves', 'stale_price']);
    expect(holdingRisk({ ...h, maxDrawdown: '-30.00' }).flags[0]).toMatchObject({ code: 'large_moves', value: '-30.00' });
  });
});

describe('drawdown', () => {
  it('recovery needed after a fall', () => {
    expect(recoveryNeeded('-50.00')).toBe('100.00');
    expect(recoveryNeeded('-20.00')).toBe('25.00');
    expect(recoveryNeeded('0.00')).toBe('0.00');
    expect(recoveryNeeded('-100.00')).toBeNull();
    expect(recoveryNeeded(null)).toBeNull();
  });
  it('a stock’s current fall from its highest recorded close', () => {
    const bars = [100, 120, 90, 108].map((close, i) => ({ date: `2026-01-0${i + 1}`, close, volume: null }));
    expect(currentDrawdown(bars)).toEqual({ available: true, peak: 120, peakDate: '2026-01-02', last: 108, percent: '-10.00' });
    expect(currentDrawdown(bars.slice(0, 1)).available).toBe(false);
  });
  it('the portfolio’s current fall on the index series', () => {
    const s = seriesDrawdown([
      { date: '2026-01-01', index: '1.0000', drawdown: '0.00' },
      { date: '2026-01-02', index: '1.2000', drawdown: '0.00' },
      { date: '2026-01-03', index: '1.0800', drawdown: '-10.00' },
    ]);
    expect(s).toEqual({ peakIndex: '1.2000', peakDate: '2026-01-02', currentIndex: '1.0800', current: '-10.00' });
  });
});

describe('stop-loss and take-profit (hypothetical)', () => {
  const pos = { price: '50.0000', quantity: '100', averageCost: '40.0000', portfolioValue: '10000.00' };
  it('from a percent or a price, with the same figures', () => {
    const byPct = stopLossPlan(pos, { percentBelow: '10' });
    const byPrice = stopLossPlan(pos, { stop: '45' });
    expect(byPct).toEqual(byPrice);
    expect(byPct).toEqual({
      ok: true,
      stop: '45.0000',
      percentBelow: '10.00',
      lossPerShare: '5.0000',
      positionLoss: '500.00',
      resultPerShareVsCost: '5.0000',
      resultVsCost: '500.00',
      portfolioImpact: '-5.00',
    });
  });
  it('refuses a stop at or above the price, and bad numbers', () => {
    expect(stopLossPlan(pos, { stop: '50' })).toEqual({ ok: false, error: 'stop_not_below_price' });
    expect(stopLossPlan(pos, { stop: '-1' })).toEqual({ ok: false, error: 'invalid_number' });
    expect(stopLossPlan(pos, { stop: '0' })).toEqual({ ok: false, error: 'not_positive' });
    expect(stopLossPlan(pos, { percentBelow: '100' })).toEqual({ ok: false, error: 'percent_range' });
    expect(stopLossPlan(pos, { percentBelow: 'abc' })).toEqual({ ok: false, error: 'invalid_number' });
  });
  it('without a cost or a portfolio value, those figures are not given', () => {
    const r = stopLossPlan({ ...pos, averageCost: null, portfolioValue: null }, { stop: '45' });
    expect(r).toMatchObject({ ok: true, resultVsCost: null, portfolioImpact: null });
  });
  it('take-profit: profit from now, against your cost, and portfolio impact', () => {
    expect(takeProfitPlan(pos, { gainPercent: '20' })).toEqual({
      ok: true,
      target: '60.0000',
      gainPercent: '20.00',
      profitPerShare: '10.0000',
      positionGain: '1000.00',
      resultPerShareVsCost: '20.0000',
      resultVsCost: '2000.00',
      returnOnCost: '50.00',
      portfolioImpact: '10.00',
    });
    expect(takeProfitPlan(pos, { target: '49.99' })).toEqual({ ok: false, error: 'target_not_above_price' });
  });
});

describe('risk / reward', () => {
  const pos = { price: '50.0000', quantity: '10' };
  it('reward ÷ risk from the current price', () => {
    expect(riskReward(pos, '45', '65')).toEqual({
      available: true,
      price: '50.0000',
      stop: '45.0000',
      target: '65.0000',
      lossPerShare: '5.0000',
      gainPerShare: '15.0000',
      potentialLoss: '50.00',
      potentialGain: '150.00',
      ratio: '3.00',
    });
  });
  it('never invents a missing level, and explains an invalid one', () => {
    expect(riskReward(pos, null, '60')).toEqual({ available: false, reason: 'missing_stop' });
    expect(riskReward(pos, '45', null)).toEqual({ available: false, reason: 'missing_target' });
    expect(riskReward(pos, '55', '60')).toEqual({ available: false, reason: 'stop_not_below_price' });
    expect(riskReward(pos, '45', '50')).toEqual({ available: false, reason: 'target_not_above_price' });
  });
});

describe('position sizing (hypothetical)', () => {
  it('maximum risk, risk per share, whole shares', () => {
    expect(positionSize({ capital: '100000', riskPercent: '1', entry: '50', stop: '45' })).toEqual({
      ok: true,
      maxRisk: '1000.00',
      riskPerShare: '5.0000',
      quantity: 200,
      positionValue: '10000.00',
      capitalUsed: '10.00',
      limitedByCapital: false,
      riskAtStop: '1000.00',
    });
    // 1000 ÷ 3 = 333.33 → 333 shares
    expect(positionSize({ capital: '100000', riskPercent: '1', entry: '50', stop: '47' })).toMatchObject({ ok: true, quantity: 333, riskAtStop: '999.00' });
  });
  it('capped by the capital when a tight stop would buy more than you have', () => {
    expect(positionSize({ capital: '10000', riskPercent: '5', entry: '50', stop: '49.5' })).toMatchObject({ ok: true, quantity: 200, limitedByCapital: true, capitalUsed: '100.00' });
  });
  it('validates every input', () => {
    const ok = { capital: '10000', riskPercent: '2', entry: '50', stop: '45' };
    expect(positionSize({ ...ok, stop: '50' })).toEqual({ ok: false, error: 'entry_not_above_stop' });
    expect(positionSize({ ...ok, stop: '55' })).toEqual({ ok: false, error: 'entry_not_above_stop' });
    expect(positionSize({ ...ok, capital: '0' })).toEqual({ ok: false, error: 'not_positive' });
    expect(positionSize({ ...ok, capital: '-5' })).toEqual({ ok: false, error: 'invalid_number' });
    expect(positionSize({ ...ok, riskPercent: '0' })).toEqual({ ok: false, error: 'not_positive' });
    expect(positionSize({ ...ok, riskPercent: '101' })).toEqual({ ok: false, error: 'risk_percent_range' });
    expect(positionSize({ ...ok, entry: '' })).toEqual({ ok: false, error: 'invalid_number' });
    expect(positionSize({ capital: '100', riskPercent: '1', entry: '50', stop: '45' })).toEqual({ ok: false, error: 'risk_below_one_share' });
  });
});

describe('volatility stops', () => {
  it('1, 2 and 3 daily standard deviations below the price; none without volatility', () => {
    expect(volatilityStops('100.0000', '2.00')).toEqual([
      { multiple: 1, stop: '98.0000', percentBelow: '2.00' },
      { multiple: 2, stop: '96.0000', percentBelow: '4.00' },
      { multiple: 3, stop: '94.0000', percentBelow: '6.00' },
    ]);
    expect(volatilityStops('100.0000', null)).toEqual([]);
  });
});

describe('stress scenarios (hypothetical)', () => {
  const holdings = [
    { assetId: 1, name: 'A', symbol: 'A', marketValue: '6000.00', priced: true },
    { assetId: 2, name: 'B', symbol: 'B', marketValue: '3000.00', priced: true },
    { assetId: 3, name: 'C', symbol: null, marketValue: '0.00', priced: false },
  ];
  it('every priced holding falls by the same percent; cash does not move', () => {
    const r = stressScenario(holdings, '1000.00', '10');
    expect(r).toMatchObject({ ok: true, declinePercent: '10.00', before: '10000.00', after: '9100.00', loss: '900.00', lossPercent: '9.00', excluded: 1 });
    if (!r.ok) throw new Error('expected a result');
    expect(r.holdings.map((h) => [h.assetId, h.loss, h.shareOfLoss])).toEqual([
      [1, '600.00', '66.67'],
      [2, '300.00', '33.33'],
    ]);
  });
  it('refuses 0, more than 100 and non-numbers', () => {
    expect(stressScenario(holdings, '0.00', '0')).toEqual({ ok: false, error: 'not_positive' });
    expect(stressScenario(holdings, '0.00', '101')).toEqual({ ok: false, error: 'percent_range' });
    expect(stressScenario(holdings, '0.00', 'x')).toEqual({ ok: false, error: 'invalid_number' });
  });
});
