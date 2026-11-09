/**
 * Thousands separators across the web app's shared display helpers: prices, quantities, grams and
 * rates, percentages, counters and chart labels, in Arabic and English. Display only: an input's
 * value stays the raw number.
 */
import { formatCount, setMoneyDisplayResolver } from '@pfm/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { formatDecimal, trimDecimal } from '../src/lib/format';
import { n as xp } from '../src/features/gamification/ui';
import { goalPercent } from '../src/features/investments/goals';
import { PriceText, compact, formatIndexPoints, formatQty } from '../src/features/investments/ui';
import { q4 } from '../src/features/investments/subscriptions/ui';

const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
const plain = (s: string) => s.replace(/[‎‏؜]/g, '').replace(/\s/g, ' ');
afterEach(() => lang('ar'));

describe.each(['ar', 'en'] as const)('grouped numbers (%s)', (l) => {
  it('prices, index points, quantities and ratios', () => {
    lang(l);
    expect(renderToStaticMarkup(createElement(PriceText, { value: '1250000.5000' }))).toContain('1,250,000.50');
    expect(formatIndexPoints('31234.5678')).toBe('31,234.5678');
    expect(formatQty('15000')).toBe('15,000');
    expect(formatQty('1234.5600')).toBe('1,234.56');
    expect(q4('25000.2500')).toBe('25,000.25');
  });

  it('grams and rates keep their precision without trailing zeros', () => {
    lang(l);
    expect(formatDecimal('1250.500')).toBe('1,250.5');
    expect(formatDecimal('0.125')).toBe('0.125');
    expect(formatDecimal('-25000')).toBe('−25,000');
  });

  it('XP, counters, percentages and chart labels', () => {
    lang(l);
    expect(xp(9260)).toBe('9,260');
    expect(formatCount(1250000)).toBe('1,250,000');
    expect(goalPercent('1234.56')).toBe('1,234.6%');
    expect(goalPercent(null)).toBe('—');
    expect(plain(compact.format(1250000))).toBe(l === 'en' ? '1.3M' : '1.3 مليون');
  });
});

describe('display only', () => {
  it("an input's value stays the raw number, never grouped", () => {
    expect(trimDecimal('1250.500')).toBe('1250.5');
    expect(Number(trimDecimal('15000.00'))).toBe(15000);
  });
});
