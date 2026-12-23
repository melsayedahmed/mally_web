/**
 * A conversion in the app, Arabic and English: the rate of the wallet's own
 * settings (else the saved one), every figure for review — original amount,
 * currency, rate and where it came from, the fee and who pays it, the final
 * amounts — exactly as the server records them (the same quoteConversion),
 * the payload that lets the server check what was reviewed, and a wallet's
 * or card's settings section.
 */
import { type ConversionSetting, type ExchangeRateEntry, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { type ConversionState, type ConversionValue, ConversionFields, ConversionReview, conversionPayload, emptyConversion, useConversion } from '../src/features/currency/ConversionFields';
import { setAmountsHidden } from '../src/lib/privacy';
import { ConversionSettingsFields, conversionSettingsChanged, conversionSettingsDraft, conversionSettingsErrors, conversionSettingsPayload } from '../src/features/currency/ConversionSettingsFields';

const bank = { id: 1, name: 'البنك الأهلي', currency: 'EGP', type: 'bank' };
const dollars = { id: 2, name: 'حساب الدولار', currency: 'USD', type: 'bank' };
const setting = (walletId: number, s: Partial<ConversionSetting>): ConversionSetting => ({ walletId, baseCurrency: 'USD', quoteCurrency: 'EGP', buyRate: null, sellRate: null, feePercent: '0', feeFixed: '0.00', updatedAt: '2026-09-01T00:00:00.000Z', ...s });
const RATE: ExchangeRateEntry = { id: 7, baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: '2026-09-01', buyRate: '48.4', sellRate: '48.6', midRate: null, notes: null, createdAt: '2026-09-01T08:00:00.000Z', updatedAt: '2026-09-01T08:00:00.000Z', usageCount: 0 };

let seen: ConversionState | null = null;
function Harness({ value, amount, review }: { value: ConversionValue; amount: string; review: boolean }) {
  const state = useConversion({ from: bank, to: dollars, date: '2026-09-10', amount, value });
  seen = state;
  return review
    ? createElement(ConversionReview, { state, from: bank, to: dollars, balances: [{ name: bank.name, currency: 'EGP', before: '10000.00', after: Money(state) }] })
    : createElement(ConversionFields, { from: bank, to: dollars, value, onChange: () => undefined, state });
}
const Money = (s: ConversionState) => (s.quote ? (10000 - Number(s.quote.sourceDebit)).toFixed(2) : '0.00');

function render(settings: ConversionSetting[], { value = emptyConversion(), amount = '4900', review = false } = {}) {
  const qc = new QueryClient();
  qc.setQueryData(['exchange-rates'], [RATE]);
  qc.setQueryData(['conversion-settings'], settings);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(Harness, { value, amount, review }))));
}

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('a conversion’s figures in the form', () => {
  it('the wallet’s own rate and fee apply by themselves, and every figure is shown', () => {
    const html = render([setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5.00' })]);
    expect(seen?.quote).toMatchObject({ rate: '49', side: 'sell', rateSource: 'wallet', rateWalletId: 1, toAmount: '100.00', fee: { amount: '54.00', payer: 'source' }, sourceDebit: '4954.00' });
    for (const s of ['مصدر سعر الصرف (USD/EGP)', 'إعدادات «البنك الأهلي» — شراء 48.8 · بيع 49', 'أسعار الصرف', 'سعر آخر لهذه العملية', 'سعر «البنك الأهلي» الخاص — يُطبق تلقائياً.', 'المبلغ الأصلي', 'المبلغ بعد التحويل', '1% + 5.00 ج.م — تتحملها «البنك الأهلي»', 'إجمالي الخصم من «البنك الأهلي»'])
      expect(html).toContain(s);
    // MoneyText: the figure and its currency label side by side.
    expect(html).toMatch(/>4,954\.00<\/span><span[^>]*>ج\.م</);
    expect(html).toMatch(/>100\.00<\/span><span[^>]*>USD</);
  });

  it('without own settings: the saved rate in effect, no fee; without any rate, one is asked for', () => {
    render([]);
    expect(seen?.quote).toMatchObject({ rate: '48.6', rateSource: 'saved', exchangeRateId: 7, fee: null });
    const custom = render([], { value: { ...emptyConversion(), source: 'custom', customRate: '' } });
    expect(seen?.quote).toBeNull();
    expect(custom).toContain('أدخل سعر الصرف لهذه العملية');
  });

  it('the payload names the rate reviewed and the fee reviewed, so the server can check both', () => {
    render([setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1' })]);
    expect(conversionPayload(emptyConversion(), seen!)).toEqual({ rateWalletId: 1, rateSide: 'sell', exchangeRate: '49', expectedFee: '49.00' });
    render([]);
    expect(conversionPayload(emptyConversion(), seen!)).toEqual({ exchangeRateId: 7, rateSide: 'sell', exchangeRate: '48.6', expectedFee: '0' });
    render([], { value: { ...emptyConversion(), source: 'custom', customRate: '50', fee: 'manual', feeAmount: '7.5' } });
    expect(conversionPayload({ ...emptyConversion(), source: 'custom', customRate: '50', fee: 'manual', feeAmount: '7.5' }, seen!)).toEqual({ exchangeRate: '50', rateSide: 'custom', conversionFee: '7.5', expectedFee: '7.50' });
    expect(conversionPayload({ ...emptyConversion(), fee: 'none' }, seen!)).toMatchObject({ applyFee: false });
  });

  it('the review: every figure, the balances after, and that they are kept as they are', () => {
    const html = render([setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1' })], { review: true });
    for (const s of ['راجع التحويل قبل التأكيد', 'السعر المطبق', 'سعر بيع البنك في إعدادات «البنك الأهلي»', 'الأرصدة بعد العملية', 'يصل إلى «حساب الدولار» صافياً']) expect(html).toContain(s);
    expect(html).toContain('4,949.00');
  });

  it('privacy mode hides every amount, the fee rule’s fixed fee too', () => {
    setAmountsHidden(true);
    try {
      const html = render([setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '5.00' })], { review: true });
      expect(html).not.toContain('4,954.00');
      expect(html).not.toContain('5.00 ج.م');
      expect(html).toContain('1% + ');
      expect(html).toContain('1 USD = 49 EGP');
    } finally {
      setAmountsHidden(false);
    }
  });

  it('English: the same figures, left to right', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render([setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1' })], { review: true });
    for (const s of ['Review the transfer before confirming', 'Original amount', 'Amount after conversion', 'Currency conversion fee', 'Balances after the operation', 'Net to “حساب الدولار”']) expect(html).toContain(s);
    expect(html).toMatch(/>4,949\.00<\/span><span[^>]*>EGP</);
    expect(html).toMatch(/>100\.00<\/span><span[^>]*>USD</);
    expect(html).toContain('dir="ltr"');
  });
});

describe('a wallet’s or card’s settings section', () => {
  it('one pair with the other currency; the draft, payload, change and errors', () => {
    const saved = conversionSettingsDraft([setting(1, { buyRate: '48.8', sellRate: '49', feePercent: '1' }), setting(2, { feeFixed: '1.00' })], 1);
    expect(saved).toEqual({ 'USD/EGP': { buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '' } });
    // One entry per pair the wallet can convert in (seven currencies: six pairs); the ones left empty are sent empty.
    const payload = conversionSettingsPayload(saved, 'EGP');
    expect(payload).toHaveLength(6);
    expect(payload[0]).toEqual({ baseCurrency: 'USD', quoteCurrency: 'EGP', buyRate: '48.8', sellRate: '49', feePercent: '1', feeFixed: '' });
    expect(payload.slice(1).every((e) => !e.buyRate && !e.sellRate && !e.feePercent && !e.feeFixed)).toBe(true);
    expect(conversionSettingsChanged(saved, saved, 'EGP')).toBe(false);
    expect(conversionSettingsChanged({ 'USD/EGP': { ...saved['USD/EGP']!, feeFixed: '2' } }, saved, 'EGP')).toBe(true);
    expect(conversionSettingsErrors({ 'settings.0.sellRate': 'x' }, 'EGP')).toEqual({ 'USD/EGP.sellRate': 'x' });

    const html = renderToStaticMarkup(createElement(ConversionSettingsFields, { currency: 'USD', name: 'هذه البطاقة', value: {}, onChange: () => undefined }));
    for (const s of ['التحويل بين العملات', 'سعر شراء البنك: ⁦1 USD = ? EGP⁩', 'سعر بيع البنك: ⁦1 USD = ? EGP⁩', 'رسوم التحويل بين العملات (%)', 'رسوم ثابتة (اختياري)', 'عند السداد لبطاقة تُطبق إعدادات البطاقة أولاً']) expect(html).toContain(s);
  });
});
