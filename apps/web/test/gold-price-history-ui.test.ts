/** Gold price history chart: one karat, one side (buy or sell), one point per recorded day. */
import { type GoldPriceHistoryPoint, priceChartWindow } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { goldChartPoints } from '../src/features/gold/price-history';

const day = (date: string, buy: string, sell: string): GoldPriceHistoryPoint => ({ date, buyPricePerGram: buy, sellPricePerGram: sell, cashbackPerGram: '0.00', savedAt: `${date}T10:00:00.000Z`, updates: [] });

describe('goldChartPoints', () => {
  it('maps the chosen side only, keeping each recorded day', () => {
    const days = [day('2026-10-15', '6300.00', '6250.00'), day('2026-10-17', '6400.00', '6350.50')];
    expect(goldChartPoints(days, 'buy').map((p) => [p.date, p.price])).toEqual([
      ['2026-10-15', '6300.00'],
      ['2026-10-17', '6400.00'],
    ]);
    expect(goldChartPoints(days, 'sell').map((p) => p.price)).toEqual(['6250.00', '6350.50']);
    expect(goldChartPoints(days, 'buy').every((p) => p.source === 'manual' && p.provider === null)).toBe(true);
    expect(goldChartPoints([], 'sell')).toEqual([]);
  });

  it('an automatic price is drawn as fetched data with its site; a typed one stays manual', () => {
    const [auto, typed] = goldChartPoints([{ ...day('2026-12-23', '6440.00', '6382.75'), autoSource: 'isagha.com' }, day('2026-10-17', '6400.00', '6350.50')], 'buy');
    expect(auto).toMatchObject({ source: 'provider', dataType: 'delayed', provider: 'isagha.com' });
    expect(typed).toMatchObject({ source: 'manual', dataType: 'manual', provider: null });
  });

  it('feeds the shared period logic: increase on one side, decrease on the other', () => {
    const days = [day('2026-10-01', '6000.00', '6100.00'), day('2026-10-17', '6300.00', '5900.00')];
    expect(priceChartWindow(goldChartPoints(days, 'buy'), 'all', '2026-10-18')).toMatchObject({ available: true, change: '300.0000', changePercent: '5.00' });
    expect(priceChartWindow(goldChartPoints(days, 'sell'), '1m', '2026-10-18')).toMatchObject({ available: true, change: '-200.0000', changePercent: '-3.28' });
  });
});
