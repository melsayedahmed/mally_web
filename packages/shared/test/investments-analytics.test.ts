import { describe, expect, it } from 'vitest';
import {
  type PriceChartPoint,
  type PricePoint,
  alertConditionMet,
  alertTargetPrice,
  dayChange,
  investmentAlertSchema,
  portfolioAllocation,
  priceChartWindow,
  replayInvestments,
  GOLD_PRICE_CHART_RANGES,
  INDEX_CHART_RANGES,
  PRICE_CHART_RANGES,
  PRICE_CHART_RANGE_LABELS,
  PRICE_HISTORY_DAYS,
  windowStartsLate,
} from '../src';

const today = '2026-10-12';
const manual = (date: string, price: string): PriceChartPoint => ({ date, price, source: 'manual', dataType: 'manual', provider: null });
const quote = (date: string, price: string): PricePoint => ({ date, price, source: 'provider', dataType: 'end_of_day', provider: 'mock', retrievedAt: `${date}T16:00:00.000Z` });

describe('price chart windows', () => {
  const points = [manual('2026-01-10', '40'), manual('2026-08-01', '50'), manual('2026-09-20', '55'), manual('2026-10-05', '60'), manual('2026-10-20', '99')];

  it('one day needs intraday quotes and is never filled from daily prices', () => {
    expect(priceChartWindow(points, '1d', today)).toEqual({ available: false, range: '1d', reason: 'intraday_required' });
  });

  it('measures from the last price on or before the period start; future-dated points are ignored', () => {
    const m = priceChartWindow(points, '1m', today);
    expect(m).toMatchObject({ available: true, from: '2026-09-12', change: '10.0000', changePercent: '20.00' });
    if (!m.available) throw new Error('expected data');
    expect(m.baseline.date).toBe('2026-08-01');
    expect(m.points.map((p) => p.date)).toEqual(['2026-08-01', '2026-09-20', '2026-10-05']);
    const y = priceChartWindow(points, '1y', today);
    expect(y).toMatchObject({ available: true, change: '20.0000', changePercent: '50.00' });
  });

  it('a period with fewer than two recorded prices is unavailable (nothing is invented)', () => {
    expect(priceChartWindow([manual('2026-10-05', '60')], '1y', today)).toMatchObject({ available: false, reason: 'insufficient_data' });
    expect(priceChartWindow([], '1w', today)).toMatchObject({ available: false, reason: 'insufficient_data' });
    // One week from 2026-10-05: that day's price is the baseline and nothing newer exists yet.
    expect(priceChartWindow(points, '1w', today)).toMatchObject({ available: false, reason: 'insufficient_data' });
    expect(priceChartWindow([...points, manual('2026-10-09', '63')], '1w', today)).toMatchObject({ available: true, change: '3.0000', changePercent: '5.00' });
  });

  it('three and five years: the periods and their labels; the history served covers five years and the price before them', () => {
    expect(PRICE_CHART_RANGES).toEqual(['1d', '1w', '1m', '3m', '6m', '1y', '3y', '5y']);
    expect(INDEX_CHART_RANGES).toEqual(['1w', '1m', '3m', '6m', '1y', '3y', '5y', 'all']);
    expect(GOLD_PRICE_CHART_RANGES).toEqual(['1w', '1m', '3m', '6m', '1y', 'all']);
    expect([PRICE_CHART_RANGE_LABELS['3y'], PRICE_CHART_RANGE_LABELS['5y']]).toEqual(['3 سنوات', '5 سنوات']);
    expect(PRICE_HISTORY_DAYS).toBe(1826 + 31);
  });

  it('three and five years are measured from the last price on or before their start, like every period', () => {
    const long = [manual('2021-09-01', '10'), manual('2023-10-01', '20'), manual('2024-10-01', '30'), manual('2026-10-05', '60')];
    const three = priceChartWindow(long, '3y', today);
    expect(three).toMatchObject({ available: true, from: '2023-10-12', baseline: { date: '2023-10-01' }, last: { date: '2026-10-05' }, change: '40.0000', changePercent: '200.00' });
    const five = priceChartWindow(long, '5y', today);
    expect(five).toMatchObject({ available: true, from: '2021-10-12', baseline: { date: '2021-09-01' }, change: '50.0000', changePercent: '500.00' });
    expect([windowStartsLate(three), windowStartsLate(five)]).toEqual([false, false]);
  });

  it('a history shorter than the period is shown as recorded, flagged, and measured from its first price — nothing is filled in', () => {
    const threeYears = [manual('2023-11-15', '20'), manual('2024-10-01', '30'), manual('2026-10-05', '60')];
    const five = priceChartWindow(threeYears, '5y', today);
    expect(five).toMatchObject({ available: true, baseline: { date: '2023-11-15' }, change: '40.0000', changePercent: '200.00' });
    if (!five.available) throw new Error('expected data');
    expect(five.points.map((p) => p.date)).toEqual(['2023-11-15', '2024-10-01', '2026-10-05']);
    expect(windowStartsLate(five)).toBe(true);
    // The same data covers three years from 2023-10-12 only partly too; "all" is never "late"; no data is not a chart.
    expect(windowStartsLate(priceChartWindow(threeYears, '3y', today))).toBe(true);
    expect(windowStartsLate(priceChartWindow(threeYears, 'all', today))).toBe(false);
    expect(windowStartsLate(priceChartWindow([], '5y', today))).toBe(false);
    expect(priceChartWindow([manual('2023-11-15', '20')], '5y', today)).toMatchObject({ available: false, reason: 'insufficient_data' });
  });
});

describe("today's change", () => {
  it('needs provider quotes of the same current session plus a previous one for every open holding', () => {
    const ok = dayChange(
      [
        { quantity: '100', points: [quote('2026-10-08', '80'), quote('2026-10-11', '82.5')] },
        { quantity: '10', points: [quote('2026-10-07', '200'), quote('2026-10-11', '190')] },
        { quantity: '0', points: [] }, // closed: ignored
      ],
      today,
    );
    // 100 × 2.5 − 10 × 10 = 150, on a base of 8,000 + 2,000.
    expect(ok).toEqual({ available: true, value: '150.00', percent: '1.50', date: '2026-10-11', previousDate: '2026-10-08', reason: null });
  });

  it('is unavailable — never partial — with manual prices, stale quotes, different sessions or no previous session', () => {
    const m: PricePoint = { ...quote('2026-10-11', '1'), source: 'manual', dataType: 'manual', provider: null, retrievedAt: null };
    expect(dayChange([{ quantity: '1', points: [quote('2026-10-10', '1'), m] }], today).reason).toBe('manual_prices');
    expect(dayChange([{ quantity: '1', points: [quote('2026-10-01', '1'), quote('2026-10-02', '2')] }], today).reason).toBe('stale');
    expect(
      dayChange(
        [
          { quantity: '1', points: [quote('2026-10-10', '1'), quote('2026-10-11', '2')] },
          { quantity: '1', points: [quote('2026-10-09', '1'), quote('2026-10-10', '2')] },
        ],
        today,
      ).reason,
    ).toBe('different_sessions');
    expect(dayChange([{ quantity: '1', points: [quote('2026-10-11', '2')] }], today).reason).toBe('missing_previous');
    expect(dayChange([], today)).toMatchObject({ available: false, value: null, reason: 'no_holdings' });
  });
});

describe('allocation and concentration', () => {
  const h = (assetId: number, marketValue: string, priced = true) => ({ assetId, name: `سهم ${assetId}`, symbol: null, marketValue, costBasis: priced ? '1.00' : marketValue, priced });

  it('one base (priced stocks + cash), largest first, unpriced excluded and disclosed', () => {
    const a = portfolioAllocation([h(1, '2000.00'), h(2, '6000.00'), h(3, '500.00', false)], '2000.00', '50');
    expect(a).toMatchObject({ total: '10000.00', stocksValue: '8000.00', cash: '2000.00', stocksWeight: '80.00', cashWeight: '20.00', excludedCost: '500.00', limit: '50.00', overLimit: 1 });
    expect(a.items.map((i) => [i.assetId, i.weight, i.weightOfStocks, i.overLimit])).toEqual([
      [2, '60.00', '75.00', true],
      [1, '20.00', '25.00', false],
    ]);
    expect(a.excluded).toEqual([{ assetId: 3, name: 'سهم 3', symbol: null, costBasis: '500.00' }]);
    // 1 ÷ (0.75² + 0.25²) = 1.6
    expect(a.effectiveHoldings).toBe('1.6');
    expect(a.top3Weight).toBe('80.00');
  });

  it('is unavailable without priced holdings; a threshold equal to the share is not exceeded', () => {
    expect(portfolioAllocation([h(1, '100.00', false)], '900.00')).toMatchObject({ available: false, items: [], total: '900.00', cashWeight: '100.00', effectiveHoldings: null, top3Weight: null });
    expect(portfolioAllocation([], '0.00')).toMatchObject({ available: false, total: '0.00', cashWeight: null });
    expect(portfolioAllocation([h(1, '250.00')], '750.00', '25').items[0]!.overLimit).toBe(false);
  });
});

describe('price alert rules', () => {
  it('targets and conditions (equal to the target counts)', () => {
    const above = { condition: 'price_above' as const, targetPrice: '90', referencePrice: null, changePercent: null };
    expect(alertTargetPrice(above)).toBe('90.0000');
    expect([alertConditionMet(above, '89.9999'), alertConditionMet(above, '90'), alertConditionMet(above, '91')]).toEqual([false, true, true]);
    const below = { condition: 'price_below' as const, targetPrice: '10.5', referencePrice: null, changePercent: null };
    expect([alertConditionMet(below, '10.5'), alertConditionMet(below, '10.5001')]).toEqual([true, false]);
    const up = { condition: 'change_up' as const, targetPrice: null, referencePrice: '33.3333', changePercent: '7.5' };
    expect(alertTargetPrice(up)).toBe('35.8333'); // 33.3333 × 1.075 = 35.83329…
    const down = { condition: 'change_down' as const, targetPrice: null, referencePrice: '100', changePercent: '12.25' };
    expect(alertTargetPrice(down)).toBe('87.7500');
    expect([alertConditionMet(down, '87.75'), alertConditionMet(down, '87.76')]).toEqual([true, false]);
  });

  it('validation keeps only the fields of the chosen rule', () => {
    const r = investmentAlertSchema.safeParse({ assetId: 1, condition: 'price_above', targetPrice: '12.5', referencePrice: '10', changePercent: '5' });
    expect(r.success && r.data).toMatchObject({ targetPrice: '12.5000', referencePrice: null, changePercent: null });
    const bad = investmentAlertSchema.safeParse({ assetId: 1, condition: 'change_up', referencePrice: '10' });
    expect(bad.success).toBe(false);
    expect(investmentAlertSchema.safeParse({ assetId: 1, condition: 'change_down', referencePrice: '10', changePercent: '99.99' }).success).toBe(true);
  });
});

describe('sale results', () => {
  it('each partial sale realizes proceeds − weighted-average cost (purchase fees included); the sum is the realized total', () => {
    const t = (id: number, type: 'deposit' | 'buy' | 'sell', date: string, quantity: string | null, unitPrice: string | null, gross: string, fees: string, net: string) => ({
      id,
      type,
      tradeDate: date,
      assetId: type === 'deposit' ? null : 1,
      quantity,
      unitPrice,
      grossAmount: gross,
      fees,
      taxes: '0.00',
      netAmount: net,
    });
    const { state, violations } = replayInvestments([
      t(1, 'deposit', '2026-01-01', null, null, '10000.00', '0.00', '10000.00'),
      t(2, 'buy', '2026-01-02', '30', '10', '300.00', '3.00', '303.00'),
      t(3, 'sell', '2026-01-03', '10', '12', '120.00', '1.00', '119.00'),
      t(4, 'sell', '2026-01-04', '20', '9', '180.00', '1.00', '179.00'),
    ]);
    expect(violations).toEqual([]);
    expect([...state.sales.values()]).toEqual([
      { transactionId: 3, assetId: 1, quantity: '10', averageCost: '10.1000', costOfSold: '101.00', proceeds: '119.00', realized: '18.00', provisional: false },
      // The position closes: the whole remaining basis (202.00) is disposed, no rounding residue.
      { transactionId: 4, assetId: 1, quantity: '20', averageCost: '10.1000', costOfSold: '202.00', proceeds: '179.00', realized: '-23.00', provisional: false },
    ]);
    expect(state.realized.toString()).toBe('-5.00');
  });
});

describe("priceChartWindow 'all' (gold price history)", () => {
  const p = (date: string, price: string) => ({ date, price, source: 'manual' as const, dataType: 'manual' as const, provider: null });
  it('covers every recorded price, measured from the first; increases and decreases', () => {
    const pts = [p('2025-01-10', '5000'), p('2026-09-01', '6000'), p('2026-10-17', '5800')];
    expect(priceChartWindow(pts, 'all', '2026-10-18')).toMatchObject({ available: true, from: '2025-01-09', change: '800.0000', changePercent: '16.00', baseline: { date: '2025-01-10' }, last: { date: '2026-10-17' } });
    expect(priceChartWindow(pts, 'all', '2026-10-18')).toHaveProperty('points.length', 3);
    expect(priceChartWindow(pts, '1m', '2026-10-18')).toMatchObject({ change: '-200.0000', changePercent: '-3.33' });
    expect(priceChartWindow([pts[0]!], 'all', '2026-10-18')).toMatchObject({ available: false, reason: 'insufficient_data' });
    expect(priceChartWindow([], 'all', '2026-10-18')).toMatchObject({ available: false, reason: 'insufficient_data' });
    // Out of order, and a price dated after "today" is never shown.
    expect(priceChartWindow([pts[2]!, pts[0]!, p('2026-11-01', '9999')], 'all', '2026-10-18')).toMatchObject({ change: '800.0000', last: { date: '2026-10-17' } });
  });
});
