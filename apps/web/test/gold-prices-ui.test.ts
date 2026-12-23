/** «أسعار الذهب اليوم» (automatic since 0144): each karat shows its own latest price, its source and when it was updated. */
import type { GoldPrice } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { lastUpdate } from '../src/features/gold/auto-prices';
import { latestPriceOf, priceSourceNote } from '../src/features/gold/forms';

const price = (karat: GoldPrice['karat'], buy: string, sell: string, updatedAt = '2026-12-23T07:00:00Z', autoSource: string | null = 'isagha.com', date = '2026-12-23'): GoldPrice => ({
  id: karat,
  createdAt: updatedAt,
  updatedAt,
  date,
  metal: 'gold',
  karat,
  buyPricePerGram: buy,
  sellPricePerGram: sell,
  cashbackPerGram: '0.00',
  autoSource,
});
// As the API returns them: latest per karat, 24 first.
const LATEST = [price(24, '6440.00', '6382.75'), price(21, '5635.00', '5585.00', '2026-12-23T13:00:00Z'), price(18, '4830.00', '4787.25', '2026-10-17T08:00:00Z', null, '2026-10-17')];

describe('today’s prices per karat', () => {
  it('each karat has its own latest price — never the 24K price or a derived one', () => {
    expect(latestPriceOf(LATEST, '21')).toMatchObject({ karat: 21, buyPricePerGram: '5635.00' });
    expect(latestPriceOf(LATEST, 22)).toBeNull();
  });

  it('the note says where a price came from: the site, or a price typed before prices became automatic', () => {
    expect(priceSourceNote(LATEST[0]!)).toMatch(/^تلقائي من isagha\.com · /);
    expect(priceSourceNote(LATEST[2]!)).toMatch(/^سعر يدوي · /);
    expect(priceSourceNote(null)).toBe('لسه ما اتجابتش أسعار الذهب والفضة — هتظهر بعد أول تحديث.');
  });

  it('the last update is the newest save among the prices', () => {
    expect(lastUpdate(LATEST)).toBe('2026-12-23T13:00:00Z');
    expect(lastUpdate([])).toBeNull();
  });
});
