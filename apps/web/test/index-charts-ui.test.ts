/** EGX30 / EGX70 EWI charts: stored closes only, each index on its own, periods measured between actual closes. Illustrative numbers. */
import { INDEX_CHART_RANGES, MARKET_BENCHMARKS, type MarketIndexObservation, marketIndexParamSchema, priceChartWindow } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { indexChartPoints, indexChartSource, manualIndexPoints } from '../src/features/investments/index-charts';

const obs = (date: string, close: string): MarketIndexObservation => ({
  date,
  close,
  open: null,
  high: null,
  low: null,
  dataType: 'end_of_day',
  retrievedAt: `${date}T15:00:00.000Z`,
  checkedAt: null,
  verification: 'unverified',
  conflictClose: null,
});

describe('index charts', () => {
  it('the main, Shariah and sector indices; the daily ranges up to five years plus all history (no one-day range)', () => {
    expect(MARKET_BENCHMARKS.slice(0, 6).map((b) => [b.id, b.name, b.kind, b.group])).toEqual([
      ['EGX30', 'EGX 30', 'price_index', 'main'],
      ['EGX70EWI', 'EGX 70 EWI', 'price_index', 'main'],
      ['EGX30TR', 'EGX 30 Total Return', 'total_return_index', 'main'],
      ['EGX30CAPPED', 'EGX 30 Capped', 'price_index', 'main'],
      ['EGX100EWI', 'EGX 100 EWI', 'price_index', 'main'],
      ['EGX33SHARIAH', 'EGX 33 Shariah', 'price_index', 'shariah'],
    ]);
    // One sector index per EGX sector.
    expect(MARKET_BENCHMARKS.filter((b) => b.group === 'sector')).toHaveLength(18);
    expect(new Set(MARKET_BENCHMARKS.map((b) => b.id)).size).toBe(MARKET_BENCHMARKS.length);
    expect(INDEX_CHART_RANGES).toEqual(['1w', '1m', '3m', '6m', '1y', '3y', '5y', 'all']);
    expect(marketIndexParamSchema.safeParse({ id: 'egx70ewi' })).toMatchObject({ success: true, data: { id: 'EGX70EWI' } });
    expect(marketIndexParamSchema.safeParse({ id: 'EGX100' }).success).toBe(false);
    expect(marketIndexParamSchema.safeParse({ id: 'egx100ewi' }).success).toBe(true);
  });

  it('maps each stored close to one provider point, nothing added', () => {
    const pts = indexChartPoints([obs('2026-10-08', '40890.2500'), obs('2026-10-11', '41010.0000')], 'eodhd');
    expect(pts).toEqual([
      { date: '2026-10-08', price: '40890.2500', source: 'provider', dataType: 'end_of_day', provider: 'eodhd' },
      { date: '2026-10-11', price: '41010.0000', source: 'provider', dataType: 'end_of_day', provider: 'eodhd' },
    ]);
    expect(indexChartPoints([], null)).toEqual([]);
  });

  it('periods use actual closes: weekends and holidays are gaps, not values; increases and decreases', () => {
    // Thu 1st, Sun 4th, (Mon 5th – Wed 7th a holiday), Thu 8th, Sun 11th; given out of order.
    const pts = indexChartPoints([obs('2026-10-11', '39500'), obs('2026-10-01', '40000'), obs('2026-10-08', '41000'), obs('2026-10-04', '40500')], 'eodhd');
    const week = priceChartWindow(pts, '1w', '2026-10-12');
    // From the last close on or before 2026-10-05 (the 4th, 40,500) to the 11th (39,500): a decrease.
    expect(week).toMatchObject({ available: true, change: '-1000.0000', changePercent: '-2.47', baseline: { date: '2026-10-04' }, last: { date: '2026-10-11' } });
    if (!week.available) throw new Error('expected data');
    expect(week.points.map((p) => p.date)).toEqual(['2026-10-04', '2026-10-08', '2026-10-11']);
    const all = priceChartWindow(pts, 'all', '2026-10-12');
    expect(all).toMatchObject({ available: true, change: '-500.0000', changePercent: '-1.25', baseline: { date: '2026-10-01' } });
    expect(priceChartWindow(pts.slice(0, 3), '1m', '2026-10-09')).toMatchObject({ available: true, change: '1000.0000', changePercent: '2.50' });
    // One close, or none, is never a chart.
    expect(priceChartWindow(pts.slice(0, 1), 'all', '2026-10-12')).toMatchObject({ available: false, reason: 'insufficient_data' });
    expect(priceChartWindow([], '3m', '2026-10-12')).toMatchObject({ available: false, reason: 'insufficient_data' });
  });

  it('EGX30 and EGX70 EWI series stay separate', () => {
    const a = indexChartPoints([obs('2026-10-01', '40000'), obs('2026-10-11', '41000')], 'eodhd');
    const b = indexChartPoints([obs('2026-10-01', '12000'), obs('2026-10-11', '11400')], 'eodhd');
    expect(priceChartWindow(a, 'all', '2026-10-12')).toMatchObject({ changePercent: '2.50' });
    expect(priceChartWindow(b, 'all', '2026-10-12')).toMatchObject({ changePercent: '-5.00' });
  });

  it('your entered values are drawn (as manual points) only when the provider supplies none', () => {
    const manual = [{ date: '2026-10-08' as const, close: '40890.0000', updatedAt: '2026-10-08T18:00:00.000Z', updates: [] }];
    expect(manualIndexPoints(manual)).toEqual([{ date: '2026-10-08', price: '40890.0000', source: 'manual', dataType: 'manual', provider: null }]);
    expect(indexChartSource(true, 5, 3)).toBe('provider');
    expect(indexChartSource(true, 0, 3)).toBe('manual');
    expect(indexChartSource(false, 5, 3)).toBe('manual'); // stored closes of an inactive provider are not shown
    expect(indexChartSource(false, 0, 0)).toBeNull();
  });
});
