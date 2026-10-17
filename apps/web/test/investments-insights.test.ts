/**
 * Dashboard stock widget and insight panels (static markup): the widget
 * shows the API's totals as they are, states loading / error / empty /
 * unavailable market data in words, and never shows an index value or a
 * headline without an active licensed source. Interaction is checked in a
 * real browser against the app.
 */
import type { InvestmentDashboard, MarketNewsView } from '@pfm/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { BenchmarkNote } from '../src/features/investments/analysis';
import { StockMarketWidget } from '../src/features/investments/dashboard-widget';
import { NewsList, newsUnavailableText } from '../src/features/investments/news';
import { ApiError } from '../src/lib/api';

const KEY = ['investments', 'dashboard'];

function render(setup: (qc: QueryClient) => void): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  setup(qc);
  const tree: ReactElement = createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(StockMarketWidget)));
  return renderToStaticMarkup(tree);
}

const news = (over: Partial<MarketNewsView> = {}): MarketNewsView => ({ state: 'not_configured', provider: null, providerName: null, lastRun: null, trackedSymbols: 0, articles: [], ...over });
const benchmark = { id: 'EGX30', name: 'EGX 30', currency: 'EGP', kind: 'price_index', description: 'مؤشر', state: 'not_configured', provider: null, providerName: null, dataType: null, last: null, previous: null, change: null, changePercent: null, retrievedAt: null } as const;

const data: InvestmentDashboard = {
  asOf: '2026-10-12',
  totals: {
    portfolios: 2,
    value: '31600.00',
    contributions: '30000.00',
    netInvested: '30000.00',
    costBasis: '5000.00',
    holdingsValue: '6600.00',
    openHoldings: 1,
    totalReturn: '1600.00',
    returnPercent: '5.33',
    realized: '0.00',
    unrealized: '1600.00',
    dividends: '108.00',
    cash: '25000.00',
    unvalued: 0,
  },
  holdings: [
    {
      portfolioId: 7,
      portfolioName: 'محفظة',
      assetId: 3,
      name: 'سهم أ',
      symbol: 'TSTA',
      quantity: '100',
      price: { price: '66.0000', date: '2026-10-02', source: 'manual', dataType: 'manual', stale: false },
      dayChange: null,
      marketValue: '6600.00',
      priced: true,
      unrealized: '1600.00',
      unrealizedPercent: '32.00',
    },
  ],
  dividends: { ytd: '108.00', last12m: '108.00', all: '108.00' },
  performance: [
    { period: '1m', twr: '1.94', available: true, startsAtInception: false, endDate: '2026-10-02' },
    { period: '3m', twr: '7.03', available: true, startsAtInception: false, endDate: '2026-10-02' },
    { period: 'ytd', twr: '7.03', available: true, startsAtInception: true, endDate: '2026-10-02' },
    { period: '1y', twr: '7.03', available: true, startsAtInception: true, endDate: '2026-10-02' },
  ],
  performanceExcluded: 0,
  indices: [benchmark],
  news: news(),
  market: { state: 'not_configured', provider: null, providerName: null, dataType: null, securities: 0, lastRun: null },
  prices: { latestDate: '2026-10-02', manual: 1, provider: 0, stale: 0, unpriced: 0 },
};

describe('dashboard stock widget', () => {
  it('shows the API totals, the holding with its price date and source, and links to the stock page', () => {
    const html = render((qc) => qc.setQueryData(KEY, data));
    for (const text of ['سوق الأسهم', '31,600.00', '30,000.00', '25,000.00', '6,600.00', '108.00', '+7.03%', 'سهم أ', 'TSTA', '66.00', 'سعر يدوي', 'الأسعار مسجلة يدوياً وليست أسعار سوق لحظية', 'نفس أرقام صفحة الأسهم']) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('href="/investments"');
    expect(html).toContain('href="/investments/7"');
    // Stocks are counted once in the dashboard's investments and net worth (the same figures), and it says so.
    expect(html).toContain('هذه القيمة محسوبة مرة واحدة ضمن «الاستثمارات» و«صافي الثروة» أعلاه');
  });

  it('without a provider: no index value and no headline, the reason instead', () => {
    const html = render((qc) => qc.setQueryData(KEY, data));
    expect(html).toContain('المقارنة بمؤشر EGX 30 غير متاحة');
    expect(html).toContain('لا يوجد مصدر أخبار مُفعّل');
    expect(html).not.toMatch(/إغلاق \d/);
  });

  it('loading, empty and error states', () => {
    expect(render(() => undefined)).toContain('aria-busy="true"');
    expect(render((qc) => qc.setQueryData(KEY, { ...data, totals: { ...data.totals, portfolios: 0 }, holdings: [] }))).toContain('لا توجد محفظة أسهم بعد');
    const failed = render((qc) => {
      qc.getQueryCache().build(qc, { queryKey: KEY }).setState({ status: 'error', error: new ApiError('الخادم غير متاح', 503, 'X'), fetchStatus: 'idle' });
    });
    expect(failed).toContain('الخادم غير متاح');
  });

  it('a performance period without data says so (never 0%)', () => {
    const html = render((qc) => qc.setQueryData(KEY, { ...data, performance: data.performance.map((p) => ({ ...p, available: false, twr: null })) }));
    expect(html).toContain('غير متاح');
    expect(html).not.toContain('0.00%');
  });
});

describe('news and benchmark notes', () => {
  it('explains each unavailable state and lists only real articles with their link', () => {
    expect(newsUnavailableText(news())).toContain('لا يوجد مصدر أخبار');
    expect(newsUnavailableText(news({ state: 'pending_license', providerName: 'EODHD' }))).toContain('MARKET_NEWS_LICENSE_CONFIRMED');
    expect(newsUnavailableText(news({ state: 'active', trackedSymbols: 0 }))).toContain('موثق الرمز');
    const html = renderToStaticMarkup(
      createElement(NewsList, {
        view: news({
          state: 'active',
          trackedSymbols: 1,
          articles: [{ id: 1, headline: 'عنوان', source: 'news.example', url: 'https://news.example/1', publishedAt: '2026-10-10T08:00:00Z', symbols: ['TSTP'], related: [{ assetId: 1, name: 'س', symbol: 'TSTP', portfolioId: 1, portfolioName: 'م' }] }],
        }),
      }),
    );
    expect(html).toContain('href="https://news.example/1"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('news.example');
    expect(html).toContain('TSTP');
    expect(renderToStaticMarkup(createElement(BenchmarkNote, { b: { ...benchmark, state: 'pending_license' } }))).toContain('لم يُؤكَّد ترخيص');
  });

  it('new numeric table cells keep the RTL page alignment', () => {
    for (const file of ['dividends.tsx', 'analysis.tsx', 'simulator.tsx', 'rebalance.tsx']) {
      const src = readFileSync(new URL(`../src/features/investments/${file}`, import.meta.url), 'utf8');
      expect(src, file).not.toMatch(/<td className="num (?!\[direction:rtl\])/);
    }
  });
});
