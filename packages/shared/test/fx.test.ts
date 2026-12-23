/**
 * Currencies and rates: which currencies a wallet can use, how a pair is
 * quoted, converting at an explicit rate (half-up, 2 decimals), checking two
 * recorded amounts against their rate, the saved rate that applies on a
 * date, and the factors of a report's currency view. Nothing here ever picks
 * a rate by itself.
 */
import { describe, expect, it } from 'vitest';
import {
  type ExchangeRateEntry,
  applicableRate,
  convertAmount,
  currencyViewQuerySchema,
  defaultRateSide,
  exchangeRateCreateSchema,
  formatPairRates,
  isConsistentConversion,
  isValidRate,
  isWalletCurrency,
  normalizeRate,
  parsePairRates,
  rateFactor,
  rateOf,
  ratePair,
  sameRate,
  transferCreateSchema,
  viewFactor,
  walletCurrencies,
} from '../src';

describe('the currencies a wallet or card can use', () => {
  it('the account’s own first, then the supported ones', () => {
    expect(walletCurrencies('EGP')).toEqual(['EGP', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'QAR']);
    expect(walletCurrencies('USD')).toEqual(['USD', 'EGP', 'EUR', 'GBP', 'SAR', 'AED', 'QAR']);
    expect(walletCurrencies('KWD')).toEqual(['KWD', 'EGP', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'QAR']);
    expect(isWalletCurrency('USD', 'EGP')).toBe(true);
    expect(isWalletCurrency('EUR', 'EGP')).toBe(true);
    expect(isWalletCurrency('JPY', 'EGP')).toBe(false);
    expect(isWalletCurrency('SAR', 'SAR')).toBe(true);
  });
});

describe('rates', () => {
  it('a positive decimal with up to 6 places', () => {
    for (const ok of ['48.5', '48.500000', '0.020619', ' 48.5 ', '1']) expect(isValidRate(ok), ok).toBe(true);
    for (const bad of ['0', '0.000000', '-1', '48.1234567', 'abc', '', '1e3']) expect(isValidRate(bad), bad).toBe(false);
    expect(isValidRate(48.5)).toBe(false);
  });

  it('normalised the way the database returns them; compared by value', () => {
    expect(normalizeRate('48.500000')).toBe('48.5');
    expect(normalizeRate('048.50')).toBe('48.5');
    expect(normalizeRate('1')).toBe('1');
    expect(sameRate('48.5', '48.500000')).toBe(true);
    expect(sameRate('48.5', '48.51')).toBe(false);
  });

  it('a pair is quoted the market’s way, whichever way the money moves', () => {
    expect(ratePair('EGP', 'USD')).toEqual({ base: 'USD', quote: 'EGP' });
    expect(ratePair('USD', 'EGP')).toEqual({ base: 'USD', quote: 'EGP' });
    expect(ratePair('USD', 'EUR')).toEqual({ base: 'EUR', quote: 'USD' });
    // Outside the market order: the account's currency is the quote, otherwise alphabetical.
    expect(ratePair('EGP', 'SAR', 'EGP')).toEqual({ base: 'SAR', quote: 'EGP' });
    expect(ratePair('SAR', 'AED', 'EGP')).toEqual({ base: 'AED', quote: 'SAR' });
    expect(() => ratePair('USD', 'USD')).toThrow(RangeError);
  });

  it('the bank’s side: selling the base takes its buying rate, buying it the selling rate', () => {
    expect(defaultRateSide('USD', 'EGP')).toBe('buy');
    expect(defaultRateSide('EGP', 'USD')).toBe('sell');
    const entry = { buyRate: '48.4', sellRate: '48.6', midRate: null };
    expect([rateOf(entry, 'buy'), rateOf(entry, 'sell'), rateOf(entry, 'mid')]).toEqual(['48.4', '48.6', null]);
  });
});

describe('converting at an explicit rate', () => {
  it('multiplies from the base, divides into it; half-up to 2 decimals', () => {
    expect(convertAmount('100', 'USD', 'EGP', '48.5').toString()).toBe('4850.00');
    expect(convertAmount('4850', 'EGP', 'USD', '48.5').toString()).toBe('100.00');
    expect(convertAmount('1000', 'EGP', 'USD', '48.5').toString()).toBe('20.62'); // 20.6185…
    expect(convertAmount('10.01', 'USD', 'EGP', '48.5').toString()).toBe('485.49'); // 485.485
    expect(convertAmount('0.01', 'EGP', 'USD', '2').toString()).toBe('0.01'); // 0.005
    expect(convertAmount('250', 'EGP', 'EGP', '99').toString()).toBe('250.00');
    expect(rateFactor('EGP', 'USD', '50').toString()).toBe('0.02');
    expect(rateFactor('USD', 'EGP', '50').toString()).toBe('50');
    expect(() => rateFactor('USD', 'EGP', '0')).toThrow(RangeError);
  });

  it('a recorded pair keeps its own orientation (a record’s rate quotes the pair it stored)', () => {
    const pair = { base: 'USD', quote: 'EGP' };
    expect(convertAmount('4850', 'EGP', 'USD', '48.5', pair).toString()).toBe('100.00');
    expect(convertAmount('100', 'USD', 'EGP', '48.5', pair).toString()).toBe('4850.00');
  });

  it('two amounts agree with a rate when one is the rounded conversion of the other', () => {
    expect(isConsistentConversion('1000', 'EGP', '20.62', 'USD', '48.5')).toBe(true);
    expect(isConsistentConversion('1000', 'EGP', '20.60', 'USD', '48.5')).toBe(false);
    // A card payment settles a typed amount: what left the wallet is its conversion.
    expect(isConsistentConversion('4850', 'EGP', '100', 'USD', '48.5')).toBe(true);
    expect(isConsistentConversion('4852', 'EGP', '100', 'USD', '48.5')).toBe(false);
    // 4,850.01 ÷ 48.5 = 100.0002… → 100.00
    expect(isConsistentConversion('4850.01', 'EGP', '100', 'USD', '48.5')).toBe(true);
  });
});

describe('the saved rate that applies on a date', () => {
  const entry = (id: number, effectiveDate: string, createdAt: string, base = 'USD', quote = 'EGP'): Pick<ExchangeRateEntry, 'id' | 'baseCurrency' | 'quoteCurrency' | 'effectiveDate' | 'createdAt'> => ({
    id,
    baseCurrency: base,
    quoteCurrency: quote,
    effectiveDate,
    createdAt,
  });
  const entries = [
    entry(1, '2026-09-01', '2026-09-01T08:00:00Z'),
    entry(2, '2026-10-01', '2026-10-01T08:00:00Z'),
    entry(3, '2026-10-01', '2026-10-01T15:00:00Z'), // recorded later the same day
    entry(4, '2026-11-01', '2026-10-20T08:00:00Z'), // effective in the future
    entry(5, '2026-10-02', '2026-10-02T08:00:00Z', 'EUR', 'EGP'),
  ];
  const pair = { base: 'USD', quote: 'EGP' };

  it('the latest effective on or before the date, the most recently recorded first on the same day', () => {
    expect(applicableRate(entries, pair, '2026-09-15')?.id).toBe(1);
    expect(applicableRate(entries, pair, '2026-10-01')?.id).toBe(3);
    expect(applicableRate(entries, pair, '2026-10-31')?.id).toBe(3);
    expect(applicableRate(entries, pair, '2026-11-01')?.id).toBe(4);
  });

  it('none before the first one, and none for another pair — then a rate is asked for, never assumed', () => {
    expect(applicableRate(entries, pair, '2026-08-31')).toBeNull();
    expect(applicableRate(entries, { base: 'EUR', quote: 'USD' }, '2026-12-01')).toBeNull();
    expect(applicableRate([], pair, '2026-10-01')).toBeNull();
  });
});

describe('a report’s currency view', () => {
  it('rates are read and written as "USD/EGP:48.75,EUR/EGP:52.1"', () => {
    const rates = parsePairRates(' USD/EGP:48.75 , EUR/EGP:52.1 ');
    expect(rates).toEqual([
      { base: 'USD', quote: 'EGP', rate: '48.75' },
      { base: 'EUR', quote: 'EGP', rate: '52.1' },
    ]);
    expect(formatPairRates(rates)).toBe('USD/EGP:48.75,EUR/EGP:52.1');
    expect(parsePairRates('')).toEqual([]);
    for (const bad of ['USD/USD:1', 'USD-EGP:1', 'USD/EGP:0', 'USD/EGP:', 'usd/egp:1']) expect(() => parsePairRates(bad), bad).toThrow(RangeError);
  });

  it('one currency counts only its own amounts; a consolidated view converts the others at its rates only', () => {
    const single = { currency: 'EGP', rates: null };
    expect(viewFactor(single, 'EGP')?.toString()).toBe('1');
    expect(viewFactor(single, 'USD')).toBeNull();
    const intoEgp = { currency: 'EGP', rates: [{ base: 'USD', quote: 'EGP', rate: '50' }] };
    expect(viewFactor(intoEgp, 'USD')?.toString()).toBe('50');
    expect(viewFactor(intoEgp, 'EUR')).toBeNull();
    const intoUsd = { currency: 'USD', rates: [{ base: 'USD', quote: 'EGP', rate: '50' }] };
    expect(viewFactor(intoUsd, 'EGP')?.toString()).toBe('0.02');
  });

  it('the query: a code and optional rates; anything else is refused', () => {
    expect(currencyViewQuerySchema.parse({ currency: 'usd' })).toEqual({ currency: 'USD', rates: undefined });
    expect(currencyViewQuerySchema.parse({ currency: 'EGP', rates: 'USD/EGP:48.5' })).toEqual({ currency: 'EGP', rates: [{ base: 'USD', quote: 'EGP', rate: '48.5' }] });
    expect(currencyViewQuerySchema.safeParse({ rates: 'USD/EGP:x' }).success).toBe(false);
    expect(currencyViewQuerySchema.safeParse({ currency: 'US' }).success).toBe(false);
  });
});

describe('validation', () => {
  it('a saved rate: two different currencies, buy ≤ sell, an optional mid; rates normalised', () => {
    const base = { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2026-09-01', buyRate: '48.40', sellRate: '48.600000' };
    expect(exchangeRateCreateSchema.parse(base)).toMatchObject({ buyRate: '48.4', sellRate: '48.6', midRate: null });
    expect(exchangeRateCreateSchema.parse({ ...base, midRate: '' }).midRate).toBeNull();
    expect(exchangeRateCreateSchema.safeParse({ ...base, buyRate: '49' }).success).toBe(false);
    expect(exchangeRateCreateSchema.safeParse({ ...base, quoteCurrency: 'USD' }).success).toBe(false);
  });

  it('a transfer carries a conversion only as given: no rate is added, none is required by the schema', () => {
    const t = transferCreateSchema.parse({ date: '2026-09-10', amount: '4850', fromWalletId: 1, toWalletId: 2 });
    expect(t).not.toHaveProperty('exchangeRate', expect.anything());
    expect(transferCreateSchema.parse({ date: '2026-09-10', amount: '4850', fromWalletId: 1, toWalletId: 2, exchangeRate: '48.50', rateSide: 'sell' })).toMatchObject({ exchangeRate: '48.5', rateSide: 'sell' });
    expect(transferCreateSchema.safeParse({ date: '2026-09-10', amount: '4850', fromWalletId: 1, toWalletId: 2, rateSide: 'market' }).success).toBe(false);
  });
});
