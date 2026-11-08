/** Connected news sources on the news page: source and language, time kind, link-check status, companies, related stories, source health, exclusion of unverified stories, Arabic and English. */
import { type IntelArticleMeta, type IntelItem, type IntelStock, type MarketIntelDetail, type MarketIntelView, type SourceHealth, articleImpact, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { NewsCenterView, NewsDetailView } from '../src/features/investments/market-intel';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));
const render = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

const held: IntelStock = { assetId: 1, name: 'cib', symbol: null, portfolioId: 7, portfolioName: 'محفظة النمو', held: true, signals: [] };
const meta = (over: Partial<IntelArticleMeta> = {}): IntelArticleMeta => ({ sourceId: 'arabfinance_en', language: 'en', timeKind: 'publisher', integrity: 'verified_match', finalUrl: null, checkedAt: '2026-11-07T10:05:00.000Z', companies: [], related: [], ...over });
const story = (key: string, headline: string, a: Partial<IntelArticleMeta>, over: Partial<IntelItem> = {}): IntelItem => ({
  key,
  kind: 'article',
  category: 'company_news',
  eventType: null,
  headline,
  publisher: 'Arab Finance',
  url: `http://arabfinance.com/en/news/newdetails/${key.split('-')[1]}`,
  publishedAt: '2026-11-07T08:00:00.000Z',
  retrievedAt: '2026-11-07T10:00:00.000Z',
  event: null,
  reliability: 'established_publisher',
  stocks: [],
  impact: articleImpact(headline, 'established_publisher'),
  storyKey: key,
  similar: 0,
  relevance: 10,
  article: meta(a),
  ...over,
});

const cib = [{ symbol: 'COMI', name: 'Commercial International Bank-Egypt (CIB)', via: 'alias' as const, evidence: 'CIB' }];
const verified = story('article-11', 'CIB raises returns on certificates', { companies: cib, related: ['article-12'] }, { stocks: [held], relevance: 50 });
const arabic = story('article-12', 'CIB يرفع عائد الشهادات متغيرة العائد', { sourceId: 'arabfinance_ar', language: 'ar', companies: cib, timeKind: 'feed_updated', related: ['article-11'] }, { publisher: 'Arab Finance', stocks: [held] });
const mismatch = story('article-13', 'Atlantica Holdings raises stake in Speed Medical to 15%', { integrity: 'mismatch', finalUrl: 'https://af.example/news/13/other' });
const pending = story('article-14', 'Egypt inflation eases to 12% in October', { integrity: 'unverifiable', checkedAt: null, timeKind: 'sitemap', sourceId: 'almal_ar', language: 'ar' }, { publisher: 'Al Mal News', category: 'market' });

const health: SourceHealth[] = [
  { id: 'arabfinance_en', publisher: 'Arab Finance', language: 'en', feeds: 10, lastRun: { status: 'ok', finishedAt: '2026-11-07T10:00:00.000Z', detail: null, counts: { new: 3 } }, stories: 450, newestPublishedAt: '2026-11-07T08:00:00.000Z', integrity: { verified_match: 40, likely_match: 2, mismatch: 1, unverifiable: 407 } },
  { id: 'almal_ar', publisher: 'Al Mal News', language: 'ar', feeds: 3, lastRun: { status: 'partial', finishedAt: '2026-11-07T10:01:00.000Z', detail: 'latest-news: http_503 after 3 tries', counts: {} }, stories: 20, newestPublishedAt: '2026-11-07T09:30:00.000Z', integrity: { verified_match: 20, likely_match: 0, mismatch: 0, unverifiable: 0 } },
];
const view = (over: Partial<MarketIntelView> = {}): MarketIntelView => ({
  calculatedAt: '2026-11-07T10:10:00.000Z',
  asOf: '2026-11-07',
  source: { state: 'not_configured', providerName: null, lastRun: null, trackedSymbols: 0, ai: 'unavailable', notifications: 'unavailable', feeds: health },
  items: [verified, arabic, mismatch, pending],
  stocks: [held],
  ...over,
});
const detail = (item: IntelItem, over: Partial<MarketIntelDetail> = {}): MarketIntelDetail => ({ calculatedAt: '2026-11-07T10:10:00.000Z', item, sameStory: [], related: [], exposure: [], ...over });

describe('news page with connected sources (Arabic)', () => {
  it('source health: each source, language, last refresh and status, stories, newest, link checks, failed feed', () => {
    const html = render(createElement(NewsCenterView, { data: view() }));
    expect(html).toContain('مصادر إخبارية عامة متصلة');
    expect(html).toContain('Arab Finance · إنجليزي');
    expect(html).toContain('Al Mal News · عربي');
    expect(html).toContain('يعمل جزئيًا');
    expect(html).toContain('latest-news: http_503 after 3 tries');
    expect(html).toContain('الروابط: 40 مطابق، 2 مطابق غالبًا، 1 غير مطابق، 407 لم يُتحقق');
    // With sources connected, the page no longer says that nothing is connected.
    expect(html).not.toContain('لا يوجد مصدر أخبار مرخّص متصل');
  });

  it('each story: source and language, time kind, link status, companies with ticker, related-language indicator', () => {
    const html = render(createElement(NewsCenterView, { data: view() }));
    expect(html).toContain('الرابط يطابق العنوان');
    expect(html).toContain('الرابط لا يطابق العنوان');
    expect(html).toContain('لم يُفحص الرابط بعد');
    expect(html).toContain('المصدر: Arab Finance · إنجليزي');
    expect(html).toContain('(وقت النشر من الناشر)');
    expect(html).toContain('(وقت تحديث الخلاصة (ليس بالضرورة وقت النشر))');
    expect(html).toContain('(وقت من خريطة الموقع (بتوقيت القاهرة))');
    expect(html).toContain('شركات مذكورة:');
    expect(html).toContain('<span class="num font-semibold" dir="ltr">COMI</span>');
    expect(html).toContain('قد يكون نفس الخبر باللغة الأخرى (1)');
    expect(html).toContain('dir="auto"');
    // Unverified stories: said so, no reading badge, no companies.
    expect(html.match(/مستبعد من مطابقة الشركات والمزاج والتحليل حتى يتأكد الرابط/g)).toHaveLength(2);
    // The original link is kept as it came from the feed.
    expect(html).toContain('href="http://arabfinance.com/en/news/newdetails/13"');
  });

  it('filters for language, link check and company appear with connected sources', () => {
    const html = render(createElement(NewsCenterView, { data: view() }));
    for (const x of ['اللغة', 'التحقق من الرابط', 'المتحقق منها فقط', 'الشركة المذكورة', 'COMI · Commercial International Bank-Egypt (CIB)']) expect(html, x).toContain(x);
    // A search that finds nothing (the API returns no items) keeps the source filters and the list's own empty message.
    const searched = render(createElement(NewsCenterView, { data: view({ items: [] }) }));
    for (const x of ['التحقق من الرابط', 'اللغة', 'Arab Finance', 'Al Mal News']) expect(searched, x).toContain(x);
    const none = render(createElement(NewsCenterView, { data: view({ items: [], source: { ...view().source, feeds: [] } }) }));
    expect(none).not.toContain('التحقق من الرابط');
    expect(none).toContain('لا يوجد مصدر أخبار مرخّص متصل');
  });

  it('detail: time kind, language, check time, where the link led, why it matched, the other-language report; a mismatch explains its exclusion', () => {
    const ok = render(createElement(NewsDetailView, { data: detail(verified, { related: [{ key: 'article-12', headline: arabic.headline, publisher: 'Arab Finance', url: arabic.url, publishedAt: arabic.publishedAt, reliability: 'established_publisher' }] }) }));
    expect(ok).toContain('مصدر الوقت');
    expect(ok).toContain('وقت النشر من الناشر');
    expect(ok).toContain('وقت التحقق');
    expect(ok).toContain('سبب المطابقة: COMI بالاسم المتداول «CIB»');
    expect(ok).toContain('قد يكون نفس الخبر باللغة الأخرى');
    expect(ok).toContain('CIB يرفع عائد الشهادات متغيرة العائد');
    expect(ok).toContain('لا يُدمج ولا يُحسب مرة واحدة');
    const bad = render(createElement(NewsDetailView, { data: detail(mismatch) }));
    expect(bad).toContain('الرابط يقود إلى صفحة لا تطابق هذا العنوان');
    expect(bad).toContain('https://af.example/news/13/other');
    expect(bad).toContain('لا تُستخرج قراءة من خبر لم يتأكد رابطه');
    expect(bad).toContain('Atlantica Holdings raises stake in Speed Medical to 15%');
    const feedTime = render(createElement(NewsDetailView, { data: detail(arabic) }));
    expect(feedTime).toContain('الوقت المعروض وقت تحديث الخلاصة');
  });
});

describe('news page with connected sources (English)', () => {
  it('every fixed text is translated; headlines, names and tickers stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const center = render(createElement(NewsCenterView, { data: view() }));
    const item = render(createElement(NewsDetailView, { data: detail(mismatch) }));
    for (const x of ['connected public news sources', 'Arab Finance · English', 'Al Mal News · Arabic', 'Partly working', 'Link matches the headline', 'Link doesn', 'Link not checked yet', 'Companies named:', 'Verified only', 'feed update time']) expect(center, x).toContain(x);
    for (const x of ['The link leads to a page that doesn', 'The link led to:', 'Time source']) expect(item, x).toContain(x);
    const visible = (html: string) =>
      html
        .replace(/<[^>]+>/g, ' ')
        .replace(/CIB يرفع عائد الشهادات متغيرة العائد|محفظة النمو/g, '');
    expect(visible(center)).not.toMatch(/[؀-ۿ]/);
    expect(visible(item)).not.toMatch(/[؀-ۿ]/);
  });
});
