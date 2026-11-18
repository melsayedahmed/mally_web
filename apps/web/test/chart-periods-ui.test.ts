/**
 * Stock and index charts: the 3- and 5-year periods and full dates. The
 * tooltip, the data table and the "change from … to …" line show day, month
 * and year in the interface language; over more than a year the time axis
 * shows month and year; a history shorter than the period is flagged, never
 * filled in.
 */
import { type PriceChartPoint, addDays, priceChartWindow, registerTranslations, setMoneyDisplayResolver, today } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { PriceLineChart, type PriceChartShownWindow, StartsLateNote } from '../src/features/investments/price-chart';
import { formatDate, formatMonthYear, formatShortDate } from '../src/lib/format';

const lang = (l: 'ar' | 'en') => {
  if (l === 'en') registerTranslations('en', en);
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
};
afterEach(() => lang('ar'));

const now = today();
const ago = (days: number) => addDays(now, -days);
const pt = (date: string, price: string): PriceChartPoint => ({ date, price, source: 'manual', dataType: 'manual', provider: null });
const shown = (points: PriceChartPoint[], range: Parameters<typeof priceChartWindow>[1]) => {
  const w = priceChartWindow(points, range, now);
  if (!w.available) throw new Error('expected a chart');
  return w as PriceChartShownWindow;
};
const axisTexts = (html: string) => [...html.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map((m) => m[1]!);

describe('full dates', () => {
  it('day, month and year in each language (Arabic with Latin digits, English day first)', () => {
    lang('ar');
    expect(formatDate('2026-11-13')).toBe('13 نوفمبر 2026');
    expect(formatMonthYear('2026-11-13')).toMatch(/نوفمبر 2026|نوف 2026/);
    lang('en');
    expect(formatDate('2026-11-13')).toBe('13 November 2026');
    expect(formatMonthYear('2026-11-13')).toBe('Nov 2026');
  });
});

describe('the price / index line chart', () => {
  const long = [pt(ago(1840), '18'), pt(ago(1100), '25'), pt(ago(500), '40'), pt(ago(3), '61')];

  for (const l of ['ar', 'en'] as const) {
    it(`five years (${l}): the table and the chart's name carry full dates; the axis shows month and year`, () => {
      lang(l);
      const html = renderToStaticMarkup(createElement(PriceLineChart, { window: shown(long, '5y'), sensitive: false, unit: 'نقطة' }));
      for (const p of long) expect(html, p.date).toContain(formatDate(p.date));
      const axis = axisTexts(html);
      expect(axis).toContain(formatMonthYear(ago(3)));
      expect(axis).not.toContain(formatShortDate(ago(3)));
    });
  }

  it('a short period keeps the day and month on its axis; the table still shows the year', () => {
    const recent = [pt(ago(20), '50'), pt(ago(10), '52'), pt(ago(2), '55')];
    const html = renderToStaticMarkup(createElement(PriceLineChart, { window: shown(recent, '1m'), sensitive: false }));
    expect(axisTexts(html)).toContain(formatShortDate(ago(2)));
    expect(html).toContain(formatDate(ago(2)));
  });
});

describe('a history shorter than the period', () => {
  const threeYears = [pt(ago(1090), '20'), pt(ago(400), '30'), pt(ago(3), '60')];

  it('is flagged with the date the data starts on, in Arabic and English; a full period is not', () => {
    const five = priceChartWindow(threeYears, '5y', now);
    lang('ar');
    const ar = renderToStaticMarkup(createElement(StartsLateNote, { window: five, what: 'الأسعار المسجلة' }));
    expect(ar).toContain('role="note"');
    expect(ar).toContain(`الأسعار المسجلة تبدأ من ${formatDate(ago(1090))} فقط`);
    lang('en');
    const english = renderToStaticMarkup(createElement(StartsLateNote, { window: five, what: 'Recorded prices' }));
    expect(english).toContain(`Recorded prices start on ${formatDate(ago(1090))} only`);
    expect(english).toContain('never filled in');
    // Three years of data fully cover one year, and "all" is never short.
    expect(renderToStaticMarkup(createElement(StartsLateNote, { window: priceChartWindow(threeYears, '1y', now), what: 'x' }))).toBe('');
    expect(renderToStaticMarkup(createElement(StartsLateNote, { window: priceChartWindow(threeYears, 'all', now), what: 'x' }))).toBe('');
  });

  it('shows only the recorded points, measured from the first one', () => {
    const w = shown(threeYears, '5y');
    expect(w.points.map((p) => p.date)).toEqual(threeYears.map((p) => p.date));
    expect(w).toMatchObject({ baseline: { date: ago(1090) }, change: '40.0000', changePercent: '200.00' });
  });
});
