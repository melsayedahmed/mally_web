/** The one number formatter: grouping in both languages, exact decimal strings, signs, percentages and safe fallbacks. */
import { afterEach, describe, expect, it } from 'vitest';
import { formatCompact, formatCount, formatMoney, formatNumber, formatPercent, setMoneyDisplayResolver } from '../src';

const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
// Arabic output carries invisible direction marks around a sign; compare the visible text.
const visible = (s: string) => s.replace(/[‎‏؜]/g, '').replace(/\s/g, ' ');
afterEach(() => lang('ar'));

describe('formatNumber', () => {
  it('groups thousands in English', () => {
    lang('en');
    expect(formatNumber(1000)).toBe('1,000');
    expect(formatNumber(15000)).toBe('15,000');
    expect(formatNumber(1250000)).toBe('1,250,000');
    expect(formatNumber(1234.56)).toBe('1,234.56');
    expect(formatNumber(-25000)).toBe('−25,000');
    expect(formatNumber('1000.50', { minimumFractionDigits: 2 })).toBe('1,000.50');
  });

  it('groups thousands in Arabic with the app’s Latin digits', () => {
    lang('ar');
    expect(formatNumber(1250000)).toBe('1,250,000');
    expect(formatNumber('1234.56')).toBe('1,234.56');
    expect(formatNumber(-25000)).toBe('−25,000');
    expect(formatNumber('-0.001')).toBe('0');
    expect(formatNumber(1000.5, { minimumFractionDigits: 2 })).toBe('1,000.50');
  });

  it('keeps an exact decimal string’s precision and drops only trailing zeros', () => {
    lang('en');
    expect(formatNumber('12345678901234.5678', { maximumFractionDigits: 4 })).toBe('12,345,678,901,234.5678');
    expect(formatNumber('8.500', { maximumFractionDigits: 4 })).toBe('8.5');
    expect(formatNumber('27.0000', { maximumFractionDigits: 4 })).toBe('27');
    expect(formatNumber('0.0001', { maximumFractionDigits: 4 })).toBe('0.0001');
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber('-6.00', { keepDecimals: true })).toBe('−6.00');
    expect(formatPercent('1234.5', { keepDecimals: true })).toBe('1,234.5%');
    expect(formatNumber('10', { keepDecimals: true })).toBe('10');
  });

  it('shows a dash for anything that is not a finite number', () => {
    for (const v of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '', 'abc', '1,000', '12px']) expect(formatNumber(v as never), String(v)).toBe('—');
    expect(formatPercent(null)).toBe('—');
    expect(formatCount(undefined)).toBe('—');
    expect(formatCompact(Number.NaN)).toBe('—');
  });

  it('writes the app’s minus sign before the digits, and a plus only when asked', () => {
    lang('en');
    expect(formatNumber(1500, { signDisplay: 'exceptZero' })).toBe('+1,500');
    expect(formatNumber(0, { signDisplay: 'exceptZero' })).toBe('0');
    expect(formatNumber(-1500, { signDisplay: 'exceptZero' })).toBe('−1,500');
    expect(formatNumber('+12.5')).toBe('12.5');
  });
});

describe('counts, percentages and chart labels', () => {
  it('counts are whole numbers', () => {
    lang('en');
    expect(formatCount(15000)).toBe('15,000');
    expect(formatCount('9260')).toBe('9,260');
  });

  it('percentages keep their sign and precision, with the % after the number', () => {
    lang('en');
    expect(formatPercent('12.5')).toBe('12.5%');
    expect(formatPercent('1234.56', { signDisplay: 'exceptZero' })).toBe('+1,234.56%');
    expect(formatPercent('-3.10', { minimumFractionDigits: 2 })).toBe('−3.10%');
    lang('ar');
    expect(formatPercent('-1250.5')).toBe('−1,250.5%');
  });

  it('compact chart labels in each language', () => {
    lang('en');
    expect(formatCompact(1250000)).toBe('1.3M');
    // The same short forms on every ICU / CLDR version (CLDR 48 en-GB would give "2.5k", "2.5bn").
    expect([2500, 2.5e9, 1.2e12].map((v) => formatCompact(v))).toEqual(['2.5K', '2.5B', '1.2T']);
    lang('ar');
    expect(visible(formatCompact(1250000))).toBe('1.3 مليون');
  });

  it('amounts keep their own formatter: grouped, two decimals, the currency label', () => {
    lang('en');
    expect(visible(formatMoney('1250000'))).toBe('EGP 1,250,000.00');
    lang('ar');
    expect(visible(formatMoney('1250000'))).toBe('1,250,000.00 ج.م');
  });
});
