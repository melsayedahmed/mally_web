/**
 * Privacy mode («إخفاء المبالغ»): one store per account; amounts blurred (a
 * stand-in of the same shape — every digit a 0 — so nothing of the real
 * figure is in the rendered text or the accessibility text), amounts inside
 * sentences masked «•••••• ج.م», money charts blurred and inert, the real
 * values untouched (inputs keep the number they submit). Rendered with react-dom/server in Node.
 * Illustrative amounts.
 */
import { formatMoney as sharedFormatMoney } from '@pfm/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExactAmountText, MoneyText } from '../src/components/ui/Card';
import { MoneyField, TextField } from '../src/components/ui/Field';
import { formatIndexPoints, formatPrice, PerformanceChart } from '../src/features/investments/ui';
import { PriceLineChart } from '../src/features/investments/price-chart';
import { AnnualChart } from '../src/features/reports/AnnualChart';
import { formatMoney } from '../src/lib/money';
import { MASK, PRIVACY_KEY_PREFIX, amountsHidden, bindPrivacyAccount, maskAmountsInText, maskedAmount, setAmountsHidden } from '../src/lib/privacy';
import { clearPrivateData } from '../src/pwa/privacy';

class MemoryStorage implements Storage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

let local: MemoryStorage;
beforeEach(() => {
  local = new MemoryStorage();
  vi.stubGlobal('window', { localStorage: local, sessionStorage: new MemoryStorage() });
  bindPrivacyAccount(null);
});
afterEach(() => {
  bindPrivacyAccount(null);
  vi.unstubAllGlobals();
});

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
/** What a person or a screen reader gets: the text between tags plus aria-label / title (class names and icon paths are not content). */
const readable = (markup: string) =>
  [...markup.matchAll(/(?:aria-label|title)="([^"]*)"/g)].map((m) => m[1]).join(' ') + ' ' + markup.replace(/<[^>]*>/g, ' ');
/** Real digits only (a blurred stand-in is all zeros). */
const realDigitsIn = (s: string) => (readable(s).match(/[1-9١-٩]/g) ?? []).join('');

describe('the privacy store', () => {
  it('starts shown; each account reads its own saved choice; signing out shows amounts again', () => {
    expect(amountsHidden()).toBe(false);
    local.setItem(`${PRIVACY_KEY_PREFIX}7`, 'true');
    bindPrivacyAccount(7);
    expect(amountsHidden()).toBe(true);
    bindPrivacyAccount(8);
    expect(amountsHidden()).toBe(false);
    bindPrivacyAccount(7);
    expect(amountsHidden()).toBe(true);
    bindPrivacyAccount(null);
    expect(amountsHidden()).toBe(false);
  });

  it('a toggle is saved for the signed-in account only, as a single boolean', () => {
    bindPrivacyAccount(3);
    setAmountsHidden(true);
    expect(local.getItem(`${PRIVACY_KEY_PREFIX}3`)).toBe('true');
    expect([...local.map.keys()]).toEqual([`${PRIVACY_KEY_PREFIX}3`]);
    // "After a refresh": the module reads it again for that account.
    bindPrivacyAccount(null);
    bindPrivacyAccount(3);
    expect(amountsHidden()).toBe(true);
    setAmountsHidden(false);
    expect(local.getItem(`${PRIVACY_KEY_PREFIX}3`)).toBe('false');
  });

  it('a missing, invalid or unreadable preference means shown', () => {
    for (const raw of ['"yes"', '1', '{', 'null', '{"hidden":true}']) {
      local.setItem(`${PRIVACY_KEY_PREFIX}5`, raw);
      bindPrivacyAccount(null);
      bindPrivacyAccount(5);
      expect(amountsHidden()).toBe(false);
    }
    vi.stubGlobal('window', {
      get localStorage(): Storage {
        throw new Error('blocked');
      },
    });
    bindPrivacyAccount(null);
    bindPrivacyAccount(6);
    expect(amountsHidden()).toBe(false);
    expect(() => setAmountsHidden(true)).not.toThrow();
    expect(amountsHidden()).toBe(true);
  });

  it('signing out keeps each account’s choice (a boolean, no financial data) and still clears the rest', async () => {
    local.setItem(`${PRIVACY_KEY_PREFIX}9`, 'true');
    local.setItem('pfm.someAccountDraft', '{"amount":"500"}');
    vi.stubGlobal('navigator', {});
    await clearPrivateData();
    expect([...local.map.keys()]).toEqual([`${PRIVACY_KEY_PREFIX}9`]);
  });
});

describe('formatters', () => {
  it('formatMoney is the shared formatter when shown, and «•••••• ج.م» when hidden — never 0', () => {
    expect(formatMoney('12500.5')).toBe(sharedFormatMoney('12500.5'));
    expect(formatMoney('-75', { withCurrency: false })).toBe(sharedFormatMoney('-75', { withCurrency: false }));
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    expect(formatMoney('12500.5')).toBe(`${MASK} ج.م`);
    expect(formatMoney('0')).toBe(`${MASK} ج.م`);
    expect(formatMoney('12500.5', { withCurrency: false })).toBe(MASK);
    expect(maskedAmount()).toBe('•••••• ج.م');
  });

  it('a share / gold price is masked; index points (not money) are not', () => {
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    expect(formatPrice('41.2500')).toBe(MASK);
    expect(formatIndexPoints('41000.5')).toMatch(/41,000\.5/);
  });

  it('amounts the server wrote into a notification are masked, the rest of the sentence stays', () => {
    const text = 'تم سداد القسط 3 من 12 بمبلغ 2,000.00 ج.م من البنك (1500 جنيه رسوم سابقة)';
    expect(maskAmountsInText(text)).toBe(text);
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    expect(maskAmountsInText(text)).toBe('تم سداد القسط 3 من 12 بمبلغ •••••• ج.م من البنك (•••••• ج.م رسوم سابقة)');
  });

  it('an amount in another currency is masked too, keeping its own label; capitals after a number that are not a currency stay', () => {
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    expect(maskAmountsInText('المستخدم 1,250.50 USD من حد 5,000.00 USD (25%).')).toBe('المستخدم •••••• USD من حد •••••• USD (25%).');
    expect(maskAmountsInText('سداد 2,000.00 ج.م بسعر 1 USD = 48.5 EGP')).not.toMatch(/2,000/);
    expect(maskAmountsInText('Used USD 1,250.50 of EGP 5,000.00')).toBe(`Used ${maskedAmount(true, 'USD')} of ${maskedAmount(true, 'EGP')}`);
    expect(maskAmountsInText('فرع 12 CIB')).toBe('فرع 12 CIB');
  });
});

describe('rendered amounts', () => {
  it('MoneyText: blurred stand-in of the same shape — the figure, its sign and its gain/loss colour are not in the page; read as «مبلغ مخفي»', () => {
    const shown = html(createElement(MoneyText, { value: '-1234.56', signed: true, colored: true }));
    expect(shown).toContain('1,234.56');
    expect(shown).toContain('text-rose-600');
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    const hidden = html(createElement(MoneyText, { value: '-1234.56', signed: true, colored: true, className: 'font-bold' }));
    expect(realDigitsIn(hidden)).toBe('');
    expect(hidden).toMatch(/class="num privacy-blur" aria-hidden="true">0,000\.00</);
    expect(hidden).toContain('مبلغ مخفي');
    expect(hidden).toContain('ج.م');
    expect(hidden).toContain('font-bold');
    expect(hidden).not.toMatch(/rose|emerald|−/);
  });

  it('ExactAmountText too', () => {
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    const hidden = html(createElement(ExactAmountText, { value: '159.375' }));
    expect(realDigitsIn(hidden)).toBe('');
    expect(hidden).toContain('>000.000<');
    expect(hidden).toContain('privacy-blur');
  });

  it('money charts are drawn blurred, inert and hidden from assistive technology, with no figure in them; an index chart stays', () => {
    const points = [
      { date: '2026-10-01', value: '1000.00', netInvested: '900.00' },
      { date: '2026-10-02', value: '1100.00', netInvested: '900.00' },
    ];
    const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, label: `شهر ${i + 1}`, totalIncome: '5000.00', totalExpenses: '3000.00', net: '2000.00' })) as never;
    const window = {
      available: true,
      points: [
        { date: '2026-10-01', price: '41.25', source: 'manual' },
        { date: '2026-10-02', price: '42.75', source: 'manual' },
      ],
      baseline: { date: '2026-10-01', price: '41.25' },
      last: { date: '2026-10-02', price: '42.75' },
      change: '1.50',
      changePercent: '3.64',
    } as never;
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    for (const el of [createElement(PerformanceChart, { points, height: 200 }), createElement(AnnualChart, { months }), createElement(PriceLineChart, { window })]) {
      const out = html(el);
      expect(out).toMatch(/^<div role="img" aria-label="الرسم مخفي لأن المبالغ مخفية"[^>]*><div aria-hidden="true" inert="" class="[^"]*blur-\[6px\]/);
      // Axes, labels and tooltips render masked underneath: no figure of the amounts in the markup (dates may remain).
      expect(out).not.toMatch(/1,?000|1,?100|5,?000|3,?000|41\.25|42\.75/);
    }
    expect(html(createElement(PriceLineChart, { window, sensitive: false }))).not.toContain('الرسم مخفي');
  });

  it('inputs keep their real value (what the form submits) and only look masked until focused', () => {
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    const money = html(createElement(MoneyField, { label: 'المبلغ', value: '2500.00', onChange: () => undefined }));
    // The real value (shown with thousands separators while typing; the form still holds "2500.00").
    expect(money).toContain('value="2,500.00"');
    expect(money).toContain('privacy-mask');
    const price = html(createElement(TextField, { label: 'سعر السهم (ج.م)', money: true, value: '41.2500', onChange: () => undefined }));
    expect(price).toContain('value="41.2500"');
    expect(price).toContain('privacy-mask');
    // A text field that is not money is left alone.
    expect(html(createElement(TextField, { label: 'الاسم', value: 'البنك', onChange: () => undefined }))).not.toContain('privacy-mask');
    setAmountsHidden(false);
    expect(html(createElement(MoneyField, { label: 'المبلغ', value: '2500.00', onChange: () => undefined }))).not.toContain('privacy-mask');
  });
});
