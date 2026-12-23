/**
 * «الشراء كان بعملة تانية»: the rate field starts from the account's saved rate for the pair — the one in effect on
 * the purchase's date. A purchase dated before the oldest rate (the automatic rates start on the day they were first
 * fetched) takes the oldest one after it rather than an empty field.
 */
import type { ExchangeRateEntry } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { savedRateFor, walletAmountFor } from '../src/features/transactions/ForeignPayment';

const entry = (id: number, base: string, quote: string, effectiveDate: string, rate: string): ExchangeRateEntry =>
  ({ id, baseCurrency: base, quoteCurrency: quote, effectiveDate, buyRate: rate, sellRate: rate, midRate: rate, notes: null, auto: true, usageCount: 0, createdAt: `${effectiveDate}T07:00:00.000Z`, updatedAt: `${effectiveDate}T07:00:00.000Z` }) as unknown as ExchangeRateEntry;

const rates = [entry(1, 'USD', 'EGP', '2026-12-23', '53.82674'), entry(2, 'USD', 'EGP', '2026-12-24', '53.9'), entry(3, 'EUR', 'EGP', '2026-12-23', '57.6')];

describe('the rate a purchase in another currency starts from', () => {
  it('the latest on or before the purchase’s day', () => {
    expect(savedRateFor(rates, 'USD', 'EGP', '2026-12-23')).toBe('53.82674');
    expect(savedRateFor(rates, 'USD', 'EGP', '2026-12-25')).toBe('53.9');
    expect(savedRateFor(rates, 'EUR', 'EGP', '2026-12-30')).toBe('57.6');
  });

  it('a purchase from before the first rate: the oldest one after it, not an empty field', () => {
    expect(savedRateFor(rates, 'USD', 'EGP', '2026-12-13')).toBe('53.82674');
    expect(walletAmountFor('22.80', 'USD', 'EGP', savedRateFor(rates, 'USD', 'EGP', '2026-12-13'))).toBe('1227.25');
  });

  it('nothing for a pair without any rate, within one currency, or before the rates load', () => {
    expect(savedRateFor(rates, 'GBP', 'EGP', '2026-12-23')).toBe('');
    expect(savedRateFor(rates, 'EGP', 'EGP', '2026-12-23')).toBe('');
    expect(savedRateFor(undefined, 'USD', 'EGP', '2026-12-23')).toBe('');
  });
});
