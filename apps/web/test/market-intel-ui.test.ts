/** Market Intelligence & News in the browser: no source is not "live news", events with their dates, facts apart from interpretation, original links, Arabic and English. */
import { type IntelItem, type IntelStock, type MarketIntelDetail, type MarketIntelView, articleImpact, eventImpact, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { NewsCenterView, NewsDetailView } from '../src/features/investments/market-intel';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));
const render = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

const held: IntelStock = { assetId: 1, name: 'سهم أ', symbol: 'AAA', portfolioId: 7, portfolioName: 'محفظة النمو', held: true, signals: [{ code: 'rsi_oversold', direction: 'bullish' }] };
const watched: IntelStock = { assetId: 2, name: 'سهم ب', symbol: 'BBB', portfolioId: 7, portfolioName: 'محفظة النمو', held: false, signals: [] };

const dividend: IntelItem = {
  key: 'dividend-1',
  kind: 'event',
  category: 'event',
  eventType: 'dividend',
  headline: null,
  publisher: null,
  url: 'https://www.egx.com.eg/ar/news/1',
  publishedAt: null,
  retrievedAt: null,
  event: {
    source: 'dividend',
    id: 1,
    kind: 'cash_dividend',
    state: 'announced',
    cancelled: false,
    verification: 'user_verified',
    provenance: 'manual',
    sourceReference: 'https://www.egx.com.eg/ar/news/1',
    terms: { ratioNew: null, ratioBase: null, perShare: '1.5000', subscriptionPrice: null },
    dates: { announcement: null, ex: '2026-11-15', record: null, effective: null, payment: '2026-11-25', subscriptionEnd: null },
  },
  reliability: 'official_disclosure',
  stocks: [held],
  impact: eventImpact('cash_dividend', false, 'user_verified', 'official_disclosure'),
  storyKey: 'dividend-1',
  similar: 0,
  relevance: 70,
};
const article: IntelItem = {
  key: 'article-5',
  kind: 'article',
  category: 'event',
  eventType: 'earnings',
  headline: 'BBB net profit falls on weaker sales',
  publisher: 'Zawya',
  url: 'https://www.zawya.com/en/x?id=5',
  publishedAt: '2026-11-06T09:00:00.000Z',
  retrievedAt: '2026-11-06T12:30:00.000Z',
  event: null,
  reliability: 'established_publisher',
  stocks: [watched],
  impact: articleImpact('BBB net profit falls on weaker sales', 'established_publisher'),
  storyKey: 'article-5',
  similar: 1,
  relevance: 35,
};

const view = (over: Partial<MarketIntelView> = {}): MarketIntelView => ({
  calculatedAt: '2026-11-07T10:00:00.000Z',
  asOf: '2026-11-07',
  source: { state: 'disabled', providerName: null, lastRun: null, trackedSymbols: 0, ai: 'unavailable', notifications: 'unavailable', feeds: [] },
  items: [dividend],
  stocks: [held, watched],
  ...over,
});

describe('news center', () => {
  it('without a licensed source: says no live news is shown, only your recorded events; AI and notifications are unavailable', () => {
    const html = render(createElement(NewsCenterView, { data: view() }));
    expect(html).toContain('لا يوجد مصدر أخبار مرخّص متصل');
    expect(html).toContain('المساعد الذكي غير مستخدم هنا');
    expect(html).toContain('إشعارات الأخبار غير متاحة بعد');
    expect(html).toContain('href="/investments/actions"');
    // The event: named from its kind, stock and terms; its reliability and the upcoming date; its link as entered.
    expect(html).toContain('توزيع أرباح — سهم أ · AAA — 1.5 للسهم');
    expect(html).toContain('إفصاح رسمي');
    expect(html).toContain('موعد قريب');
    expect(html).toContain('الإعلان: غير مسجل');
    expect(html).toContain('href="https://www.egx.com.eg/ar/news/1"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('href="/investments/intelligence/risk?portfolio=7"');
    // Sentiment is never computed from events or a small sample.
    expect(html).toContain('بيانات غير كافية');
    expect(html).not.toMatch(/XP|نقاط خبرة/);
  });

  it('with a source: publication and retrieval times apart, publisher, duplicates counted, the original link unchanged', () => {
    const html = render(createElement(NewsCenterView, { data: view({ source: { state: 'active', providerName: 'Mock news', lastRun: { status: 'ok', finishedAt: '2026-11-06T12:30:00.000Z', detail: null }, trackedSymbols: 2, ai: 'unavailable', notifications: 'unavailable', feeds: [] }, items: [dividend, article] }) }));
    expect(html).toContain('Mock news');
    expect(html).toContain('الناشر: Zawya');
    expect(html).toMatch(/نُشر .*6/);
    expect(html).toMatch(/جُلب /);
    expect(html).toContain('1 تقرير آخر عن نفس الخبر');
    expect(html).toContain('href="https://www.zawya.com/en/x?id=5"');
    expect(html).toContain('مراقَب');
    expect(html).toContain('سلبي محتمل');
  });

  it('nothing at all: an empty state that invents nothing', () => {
    const html = render(createElement(NewsCenterView, { data: view({ items: [] }) }));
    expect(html).toContain('لا توجد أخبار أو أحداث لأسهمك بعد');
    expect(html).toContain('لا تُعرض أخبار مختلقة');
  });
});

describe('news detail', () => {
  const detail = (item: IntelItem, over: Partial<MarketIntelDetail> = {}): MarketIntelDetail => ({ calculatedAt: '2026-11-07T10:00:00.000Z', item, sameStory: [], related: [], exposure: [], ...over });

  it('an article: facts from the source, interpretation with its words, what is unknown, no summary (copyright), and the other reports', () => {
    const html = render(
      createElement(NewsDetailView, {
        data: detail(article, { sameStory: [{ key: 'article-6', headline: 'copy', publisher: 'other.example', url: 'https://other.example/c', publishedAt: '2026-11-06T10:00:00.000Z', reliability: 'unverified' }] }),
      }),
    );
    expect(html).toContain('الحقائق من المصدر');
    expect(html).toContain('القراءة (تفسير بقواعد ثابتة، ليست توقعًا)');
    expect(html).toContain('الكلمات التي طابقت: falls');
    expect(html).toContain('يُحفظ العنوان فقط');
    expect(html).toContain('ملخص المقال غير متاح');
    expect(html).toContain('لا يقول التطبيق إن السهم سيرتفع أو ينخفض');
    expect(html).toContain('غير مؤكد');
    expect(html).toContain('href="https://other.example/c"');
    expect(html).toContain('لا تملك أسهمًا في هذه الشركة');
  });

  it('an event: its own dates, missing ones said, verification, your exposure and the scanner signal', () => {
    const html = render(createElement(NewsDetailView, { data: detail(dividend, { exposure: [{ assetId: 1, name: 'سهم أ', symbol: 'AAA', portfolioId: 7, portfolioName: 'محفظة النمو', quantity: '100', marketValue: '5000.00', priced: true, weight: '25.00' }] }) }));
    expect(html).toContain('الحقائق كما سجلتها');
    expect(html).toContain('تحققت منه من الإفصاح الرسمي');
    expect(html).toContain('تاريخ الإعلان غير مسجل');
    expect(html).toContain('ثقة عالية');
    expect(html).toContain('RSI في منطقة التشبع البيعي');
    expect(html).toContain('25.00%');
    expect(html).toContain('رابط المصدر كما أدخلته');
  });

  it('English: every fixed text translated; only names and headlines stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const center = render(createElement(NewsCenterView, { data: view({ items: [dividend, article] }) }));
    const item = render(createElement(NewsDetailView, { data: detail(dividend) }));
    for (const x of ['No licensed news source is connected', 'News sentiment', 'Needs your attention', 'Official disclosure', 'Dividend', 'Possibly negative', 'Original source']) expect(center, x).toContain(x);
    for (const x of ['Facts as you recorded them', 'What it may mean for you', 'The announcement date isn', 'High confidence']) expect(item, x).toContain(x);
    // Signal labels are set when the shared module loads (the app reloads on a language change).
    const visible = (html: string) =>
      html
        .replace(/<[^>]+>/g, ' ')
        .replace(/سهم أ|سهم ب|محفظة النمو/g, '')
        .replace(/RSI في منطقة التشبع البيعي|صاعدة/g, '');
    expect(visible(center)).not.toMatch(/[؀-ۿ]/);
    expect(visible(item)).not.toMatch(/[؀-ۿ]/);
  });
});
