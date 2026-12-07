/**
 * A conversion's figures (quoteConversion), as both the server records them
 * and the app shows them for review: whose settings apply (the card's, else
 * the source's, else the destination's), the rate (chosen, else the settings
 * wallet's own, else the saved one in effect, else none — never assumed),
 * both amounts (half-up, 2 decimals), the fee (percent of the paying side's
 * amount + fixed, in its currency) and what each wallet finally loses or
 * gains. And the settings' own validation.
 */
import { describe, expect, it } from 'vitest';
import {
  type ConversionQuoteInput,
  type ConversionSetting,
  FinancialRuleError,
  conversionFeeRule,
  conversionSettingInputSchema,
  conversionSettingsOf,
  quoteConversion,
} from '../src';

const pair = { base: 'USD', quote: 'EGP' };
const bank = { id: 1, name: 'البنك', currency: 'EGP', type: 'bank' };
const dollars = { id: 2, name: 'دولار', currency: 'USD', type: 'bank' };
const card = { id: 3, name: 'بطاقة', currency: 'USD', type: 'card', isCreditCard: true };
// A wallet of type "card" with no credit card (an ordinary wallet kept as "card"): never treated as a card.
const plainCard = { id: 4, name: 'بطاقة قديمة', currency: 'USD', type: 'card' };
const setting = (walletId: number, s: Partial<ConversionSetting> = {}): ConversionSetting => ({
  walletId,
  baseCurrency: 'USD',
  quoteCurrency: 'EGP',
  buyRate: null,
  sellRate: null,
  feePercent: '0',
  feeFixed: '0.00',
  updatedAt: '2026-09-01T00:00:00.000Z',
  ...s,
});
const entry = (id: number, effectiveDate: string, buyRate: string, sellRate: string) => ({ id, baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate, createdAt: `${effectiveDate}T08:00:00.000Z`, buyRate, sellRate, midRate: null });
const quote = (i: Partial<ConversionQuoteInput>) =>
  quoteConversion({ from: bank, to: dollars, date: '2026-09-10', pair, rate: { kind: 'auto' }, fee: { kind: 'settings' }, settings: [], entries: [], ...i });
const ruleOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof FinancialRuleError ? e.code : String(e);
  }
  return null;
};

describe('whose settings a conversion uses', () => {
  it('the card’s, else the source’s, else the destination’s — the first with settings for the pair', () => {
    const all = [setting(1, { feePercent: '1' }), setting(2, { feePercent: '2' }), setting(3, { feePercent: '3' })];
    expect(conversionSettingsOf(bank, dollars, pair, all)?.walletId).toBe(1);
    expect(conversionSettingsOf(bank, card, pair, all)?.walletId).toBe(3);
    expect(conversionSettingsOf(bank, dollars, pair, all.slice(1))?.walletId).toBe(2);
    expect(conversionSettingsOf(bank, card, pair, all.slice(0, 1))?.walletId).toBe(1);
    expect(conversionSettingsOf(bank, dollars, pair, [setting(1, { baseCurrency: 'EUR' })])).toBeNull();
  });

  it('a wallet of type "card" without a credit card is an ordinary wallet: the source’s settings still come first', () => {
    const all = [setting(1, { feePercent: '1' }), setting(4, { feePercent: '4' })];
    expect(conversionSettingsOf(bank, plainCard, pair, all)?.walletId).toBe(1);
    expect(conversionSettingsOf(plainCard, bank, pair, all)?.walletId).toBe(4);
    // A real credit card still comes first, whichever side it is on.
    expect(conversionSettingsOf(plainCard, card, pair, [setting(4), setting(3)])?.walletId).toBe(3);
  });
});

describe('the rate', () => {
  it('the settings wallet’s own: its selling rate to buy dollars, its buying rate to sell them', () => {
    const s = [setting(1, { buyRate: '48.8', sellRate: '49' })];
    expect(quote({ amount: '4900', settings: s })).toMatchObject({ rate: '49', side: 'sell', rateSource: 'wallet', rateWalletId: 1, exchangeRateId: null, toAmount: '100.00' });
    expect(quote({ from: dollars, to: bank, amount: '100', settings: s })).toMatchObject({ rate: '48.8', side: 'buy', rateWalletId: 1, toAmount: '4880.00' });
  });

  it('else the saved rate in effect on the date; else none — asked for, never assumed', () => {
    const entries = [entry(7, '2026-08-01', '47.4', '47.6'), entry(8, '2026-09-01', '48.4', '48.6'), entry(9, '2026-10-01', '50', '51')];
    expect(quote({ amount: '4860', entries, settings: [setting(1, { feePercent: '1' })] })).toMatchObject({ rate: '48.6', side: 'sell', rateSource: 'saved', exchangeRateId: 8, settingsWalletId: 1 });
    expect(quote({ amount: '4760', entries, date: '2026-08-15' })).toMatchObject({ exchangeRateId: 7, toAmount: '100.00' });
    expect(ruleOf(() => quote({ amount: '100', entries, date: '2026-07-01' }))).toBe('EXCHANGE_RATE_REQUIRED');
    expect(ruleOf(() => quote({ amount: '100' }))).toBe('EXCHANGE_RATE_REQUIRED');
  });

  it('a choice: a wallet’s own side, a saved entry’s side, or a typed rate; a reviewed rate must still be it', () => {
    const s = [setting(2, { buyRate: '48', sellRate: '49' })];
    const entries = [entry(8, '2026-09-01', '48.4', '48.6')];
    expect(quote({ amount: '4800', settings: s, rate: { kind: 'wallet', walletId: 2, side: 'buy' } })).toMatchObject({ rate: '48', rateWalletId: 2, toAmount: '100.00' });
    expect(quote({ amount: '4840', entries, rate: { kind: 'saved', entryId: 8, side: 'buy' } })).toMatchObject({ rate: '48.4', side: 'buy', exchangeRateId: 8 });
    expect(quote({ amount: '5000', settings: s, rate: { kind: 'custom', rate: '50' } })).toMatchObject({ rate: '50', side: 'custom', rateSource: 'custom', rateWalletId: null });
    expect(ruleOf(() => quote({ amount: '100', settings: s, rate: { kind: 'wallet', walletId: 9, side: 'buy' } }))).toBe('INVALID_REFERENCE');
    expect(ruleOf(() => quote({ amount: '100', settings: [setting(2, { feeFixed: '1.00' })], rate: { kind: 'wallet', walletId: 2, side: 'buy' } }))).toBe('INVALID_INPUT');
    expect(ruleOf(() => quote({ amount: '100', entries, rate: { kind: 'saved', entryId: 99, side: 'buy' } }))).toBe('INVALID_REFERENCE');
    expect(ruleOf(() => quote({ amount: '100', entries, rate: { kind: 'saved', entryId: 8, side: 'mid' } }))).toBe('INVALID_INPUT');
    expect(ruleOf(() => quote({ amount: '4900', settings: s, expectedRate: '48.5' }))).toBe('INVALID_INPUT');
    expect(quote({ amount: '4900', settings: s, expectedRate: '49.000' }).rate).toBe('49');
  });
});

describe('the amounts', () => {
  it('half-up to two decimals each way; a fixed received amount (a card payment) gives the amount sent', () => {
    const custom = { kind: 'custom', rate: '48.37' } as const;
    expect(quote({ amount: '1000', rate: custom }).toAmount).toBe('20.67');
    expect(quote({ toAmount: '100', rate: custom })).toMatchObject({ amount: '4837.00', toAmount: '100.00' });
    expect(quote({ amount: '1000', toAmount: '20.67', rate: custom }).toAmount).toBe('20.67');
    expect(ruleOf(() => quote({ amount: '1000', toAmount: '21', rate: custom }))).toBe('INVALID_INPUT');
    expect(ruleOf(() => quote({ amount: '0.20', rate: { kind: 'custom', rate: '50' } }))).toBe('INVALID_INPUT');
  });
});

describe('the fee', () => {
  it('percent of the paying side’s amount + fixed, in its currency, paid by the settings wallet', () => {
    const fromSource = quote({ amount: '4900', settings: [setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5.00' })] });
    expect(fromSource).toMatchObject({ toAmount: '100.00', fee: { amount: '54.00', currency: 'EGP', payer: 'source', walletId: 1 }, sourceDebit: '4954.00', destinationCredit: '100.00' });
    expect(fromSource.fee?.rule).toMatchObject({ method: 'percentage', percent: '1', fixedFee: '5.00', payer: 'source' });

    const fromCard = quote({ to: card, toAmount: '100', settings: [setting(3, { buyRate: '49', sellRate: '49.5', feePercent: '2' })] });
    expect(fromCard).toMatchObject({ amount: '4950.00', fee: { amount: '2.00', currency: 'USD', payer: 'destination', walletId: 3 }, sourceDebit: '4950.00', destinationCredit: '98.00' });

    // A fixed fee alone; 0.333% rounds half-up.
    expect(quote({ amount: '1000', rate: { kind: 'custom', rate: '50' }, settings: [setting(1, { feeFixed: '3.00' })] }).fee).toMatchObject({ amount: '3.00', rule: { method: 'fixed' } });
    expect(quote({ amount: '1000', rate: { kind: 'custom', rate: '50' }, settings: [setting(1, { feePercent: '0.333' })] }).fee?.amount).toBe('3.33');
    // A fee as large as what arrives can't be borne by the destination.
    expect(ruleOf(() => quote({ amount: '5000', rate: { kind: 'custom', rate: '50' }, settings: [setting(2, { feeFixed: '100.00' })] }))).toBe('INVALID_INPUT');
  });

  it('entered for the operation (the source’s), none, or a recorded rule', () => {
    const s = [setting(1, { feePercent: '1' })];
    const custom = { kind: 'custom', rate: '50' } as const;
    expect(quote({ amount: '5000', rate: custom, settings: s, fee: { kind: 'manual', amount: '7.5' } }).fee).toEqual({ amount: '7.50', currency: 'EGP', payer: 'source', walletId: 1, rule: null });
    expect(quote({ amount: '5000', rate: custom, settings: s, fee: { kind: 'manual', amount: '0' } }).fee).toBeNull();
    expect(quote({ amount: '5000', rate: custom, settings: s, fee: { kind: 'none' } })).toMatchObject({ fee: null, sourceDebit: '5000.00' });
    const recorded = conversionFeeRule(setting(1, { feePercent: '2', feeFixed: '1.00' }), 'source')!;
    expect(quote({ amount: '5000', rate: custom, settings: s, fee: { kind: 'rule', rule: recorded } }).fee?.amount).toBe('101.00');
    expect(conversionFeeRule(setting(1), 'source')).toBeNull();
  });
});

describe('the settings’ own validation', () => {
  const parse = (v: Record<string, unknown>) => conversionSettingInputSchema.safeParse({ baseCurrency: 'USD', quoteCurrency: 'EGP', ...v });
  it('both rates or neither, buy ≤ sell; a percent from 0 to under 100; a fixed fee of 0 or more', () => {
    expect(parse({ buyRate: '48.5', sellRate: '49', feePercent: '1.5', feeFixed: '2' }).data).toEqual({ baseCurrency: 'USD', quoteCurrency: 'EGP', buyRate: '48.5', sellRate: '49', feePercent: '1.5', feeFixed: '2.00' });
    expect(parse({}).data).toEqual({ baseCurrency: 'USD', quoteCurrency: 'EGP', buyRate: null, sellRate: null, feePercent: '0', feeFixed: '0.00' });
    expect(parse({ feePercent: '0.2500' }).data?.feePercent).toBe('0.25');
    for (const bad of [{ buyRate: '48' }, { sellRate: '48' }, { buyRate: '50', sellRate: '49' }, { feePercent: '100' }, { feePercent: '1.23456' }, { feePercent: 'x' }, { feeFixed: '-1' }, { quoteCurrency: 'USD' }]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
