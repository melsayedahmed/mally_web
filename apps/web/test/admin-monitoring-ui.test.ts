/**
 * The status page's monitoring pieces: every check shows its value, its state,
 * why, its source, when it was read and how fresh that is — and "unknown" is
 * always worded as "could not check", never as healthy. Arabic and English.
 */
import { type MonitoringCheck, defaultThresholds, monitoringPart, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckRow, PartCard, StateLegend, ago, valueText } from '../src/features/admin/monitoring';

const lang = (l: 'ar' | 'en') => {
  if (l === 'en') registerTranslations('en', en);
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
};
afterEach(() => lang('ar'));

const now = new Date().toISOString();
const latency: MonitoringCheck = { key: 'db.latency', state: 'warning', value: 250, unit: 'ms', threshold: 'dbLatencyMs', reason: null, source: 'database', checkedAt: now, freshness: 'fresh' };
const unknown: MonitoringCheck = { key: 'server.collector', state: 'unknown', value: null, unit: 'text', threshold: null, reason: 'collector_unavailable', source: 'host', checkedAt: null, freshness: 'missing' };
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el).replace(/<!-- -->/g, '');

describe('a check', () => {
  it('Arabic: value, state, source, last checked, freshness and the limits in force', () => {
    lang('ar');
    const html = render(createElement(CheckRow, { c: latency, thresholds: defaultThresholds() }));
    expect(html).toContain('زمن الاستجابة');
    expect(html).toContain('250 مللي ثانية');
    expect(html).toContain('تحذير');
    expect(html).toContain('المصدر: قاعدة البيانات');
    expect(html).toContain('آخر فحص: الآن');
    expect(html).toContain('البيانات: حديثة');
    expect(html).toContain('الحدود: تحذير 200 · حرج 1,000');
  });

  it('English: the same, translated', () => {
    lang('en');
    const html = render(createElement(CheckRow, { c: latency, thresholds: defaultThresholds() }));
    for (const text of ['Last checked: Now', 'Data: Fresh', 'Source: Database', 'Warning', 'Limits: warning 200 · critical 1,000']) expect(html).toContain(text);
    expect(render(createElement(StateLegend))).toContain('mean all is well');
    const missing = render(createElement(CheckRow, { c: unknown }));
    expect(missing).toContain('Unknown');
    expect(missing).toContain('Data: No reading');
    expect(missing).not.toContain('Healthy');
  });

  it('unknown says it could not be checked — not healthy — with the reason and "no reading"', () => {
    lang('ar');
    const html = render(createElement(CheckRow, { c: unknown }));
    expect(html).toContain('غير معروف');
    expect(html).not.toContain('سليم');
    expect(html).toContain('مجمّع بيانات الخادم غير مُثبَّت أو غير مقروء بعد');
    expect(html).toContain('آخر فحص: لم تُقرأ');
    expect(html).toContain('البيانات: لا توجد قراءة');
    expect(valueText(unknown)).toBe('—');
  });
});

describe('a part and the legend', () => {
  it('the part takes its worst check; the legend explains all four states, unknown included', () => {
    lang('ar');
    const card = render(createElement(PartCard, { title: 'قاعدة البيانات', icon: null, part: monitoringPart([latency, { ...latency, key: 'db.size', state: 'healthy', unit: 'bytes', value: 52_428_800 }]) }));
    expect(card).toContain('تحذير');
    expect(card).toContain('50 ميجابايت');
    const legend = render(createElement(StateLegend));
    for (const word of ['سليم', 'تحذير', 'حرج', 'غير معروف', 'لا يعني أن كل شيء سليم']) expect(legend).toContain(word);
  });

  it('time since a reading', () => {
    lang('ar');
    const t0 = Date.parse('2026-11-21T12:00:00Z');
    expect(ago('2026-11-21T11:59:55Z', t0)).toBe('الآن');
    expect(ago('2026-11-21T11:55:00Z', t0)).toBe('منذ 5 د');
    expect(ago('2026-11-21T09:00:00Z', t0)).toBe('منذ 3 س');
    expect(ago(null, t0)).toBe('لم تُقرأ');
  });
});
