/** «سعر الذهب اليوم»: the form shows and edits the chosen karat's own price, never another karat's. */
import type { GoldPrice } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { latestPriceOf, marketPriceFields } from '../src/features/gold/forms';

const price = (karat: GoldPrice['karat'], buy: string, sell: string, cashback = '0.00', date = '2026-10-17'): GoldPrice => ({
  id: karat,
  createdAt: '2026-10-17T00:00:00Z',
  updatedAt: '2026-10-17T00:00:00Z',
  date,
  karat,
  buyPricePerGram: buy,
  sellPricePerGram: sell,
  cashbackPerGram: cashback,
});
// As the API returns them: latest per karat, 24 first.
const LATEST = [price(24, '7300.00', '7250.00', '28.50'), price(21, '6400.00', '6350.50', '0.00', '2026-10-16'), price(18, '5480.25', '5430.00')];

describe('per-karat market price fields', () => {
  it("each karat loads its own latest price (select value is a string)", () => {
    expect(marketPriceFields(LATEST, '24')).toEqual({ buyPricePerGram: '7300.00', sellPricePerGram: '7250.00', cashbackPerGram: '28.50' });
    expect(marketPriceFields(LATEST, '21')).toEqual({ buyPricePerGram: '6400.00', sellPricePerGram: '6350.50', cashbackPerGram: '0.00' });
    expect(marketPriceFields(LATEST, 18)).toEqual({ buyPricePerGram: '5480.25', sellPricePerGram: '5430.00', cashbackPerGram: '0.00' });
    expect(latestPriceOf(LATEST, '21')).toMatchObject({ karat: 21, date: '2026-10-16' });
  });

  it('a karat without a price gets empty fields — never the 24K price or a derived one', () => {
    expect(marketPriceFields(LATEST, '22')).toEqual({ buyPricePerGram: '', sellPricePerGram: '', cashbackPerGram: '0.00' });
    expect(latestPriceOf(LATEST, 22)).toBeNull();
    expect(marketPriceFields([], 24)).toEqual({ buyPricePerGram: '', sellPricePerGram: '', cashbackPerGram: '0.00' });
  });
});
