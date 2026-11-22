/**
 * Investment Intelligence panels (static markup): a price always shows its
 * source and age, delayed and closing prices are never labelled live, missing
 * data says why, and a proposal states what it does not assume.
 */
import { type AiStatus, type CommandCenter, type ScannerResult, pastSignals, rateSignal, scanBars, INDICATOR_SETTINGS, LIVE_QUOTE_MAX_MINUTES, MANUAL_PRICE_STALE_DAYS, type NotificationPreferences, PROVIDER_QUOTE_STALE_DAYS, type PriceProvenance, type ProposalImpact, type StockAnalysis, stockIndicators } from '@pfm/shared';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { IntelligenceDisclaimer, ProposalResult, ProvenanceLine, StockAnalysisView } from '../src/features/investments/intelligence';
import { IntelligenceNavView, intelligenceNavItems, intelligencePageOf, legacyIntelligencePath } from '../src/features/investments/intelligence-nav';
import { routeId } from '../src/features/investments/intelligence-shell';
import { IntelligenceSettingsView } from '../src/features/investments/intelligence-settings';
import { ScannerView, SignalDetailView } from '../src/features/investments/scanner';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../src/components/ui/Toast';

const render = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

const provenance = (over: Partial<PriceProvenance> = {}): PriceProvenance => ({
  source: 'provider',
  provider: 'mock',
  dataType: 'delayed',
  sourceTimestamp: '2026-06-10',
  fetchedAt: '2026-06-10T09:00:00Z',
  ageDays: 0,
  freshness: 'current',
  confidence: 'licensed_provider',
  ...over,
});

describe('price provenance line', () => {
  it('names the data type and source, and a delayed price is not called live', () => {
    const html = render(createElement(ProvenanceLine, { provenance: provenance() }));
    expect(html).toContain('متأخر');
    expect(html).toContain('MOCK');
    expect(html).toContain('حديث');
    expect(html).not.toContain('لحظي');
  });
  it('a holding without a price says it is valued at cost', () => {
    expect(render(createElement(ProvenanceLine, { provenance: null }))).toContain('مُقيَّم بالتكلفة');
  });
});

describe('stock analysis', () => {
  const data: StockAnalysis = {
    assetId: 1,
    portfolioId: 1,
    name: 'سهم أ',
    symbol: 'TSTA',
    holding: null,
    observations: 3,
    firstDate: '2026-06-08',
    lastDate: '2026-06-10',
    lastClose: '10.0000',
    adjustedForCorporateActions: true,
    provenance: provenance({ source: 'manual', provider: null, dataType: 'manual', confidence: 'user_entered' }),
    indicators: stockIndicators([]),
    evidence: [],
  };
  it('explains each unavailable reading and the restated prices', () => {
    const html = render(createElement(StockAnalysisView, { data }));
    expect(html).toContain('يلزم 15 سعرًا مسجلًا، والمتاح 0');
    expect(html).toContain('الأسعار السابقة معدّلة حسابيًا');
  });
});

describe('proposal result', () => {
  const impact: ProposalImpact = {
    gross: '5000.00',
    fees: '0.00',
    cost: '5000.00',
    cashBefore: '1000.00',
    cashAfter: '-4000.00',
    shortfall: '4000.00',
    weightBefore: '0.00',
    weightAfter: '100.00',
    levelAfter: 'high',
    averageCostAfter: '50.0000',
    after: [],
    newBreaches: [{ scope: 'stock', key: '-1', label: 'سهم جديد', weight: '100.00', threshold: '25.00', level: 'high', priceDate: null, stale: false }],
    settings: { stockWarning: '25.00', stockHigh: '40.00', sectorWarning: '50.00' },
  };
  it('states the shortfall and the crossed limit, assuming no money', () => {
    const html = render(createElement(ProposalResult, { impact }));
    expect(html).toContain('لم نفترض أي إيداع أو اقتراض');
    expect(html).toContain('يتجاوز حد التركّز');
  });
});

describe('disclaimer', () => {
  it('says this is not advice and that nothing is executed', () => {
    const html = render(createElement(IntelligenceDisclaimer));
    expect(html).toContain('ليست توصية');
    expect(html).toContain('لا ينفذ التطبيق أي صفقة');
  });
});

describe('the nine-page Intelligence menu', () => {
  const nav = (portfolioId: number | null, assetId: number | null, path = '/investments/intelligence') =>
    renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(IntelligenceNavView, { items: intelligenceNavItems(portfolioId, assetId), current: intelligencePageOf(path) })));

  it('lists every page; the built ones are links to their own routes, the planned one (Copilot) is disabled and marked coming soon', () => {
    const items = intelligenceNavItems(7, 42);
    expect(items.map((i) => i.key)).toEqual(['center', 'portfolio', 'performance', 'trading', 'stock', 'news', 'risk', 'scanner', 'copilot', 'lab', 'settings']);
    expect(items.filter((i) => i.to).map((i) => i.to)).toEqual([
      '/investments/intelligence',
      '/investments/intelligence/portfolios/7',
      '/investments/intelligence/performance?portfolio=7',
      '/investments/intelligence/trading?portfolio=7',
      '/investments/intelligence/stocks/42',
      '/investments/intelligence/news',
      '/investments/intelligence/risk?portfolio=7',
      '/investments/intelligence/scanner',
      '/investments/intelligence/strategy-lab',
      '/investments/intelligence/settings',
    ]);
    expect(items.filter((i) => i.planned).map((i) => i.key)).toEqual(['copilot']);
    expect(items.filter((i) => i.planned).every((i) => i.to === null)).toBe(true);
    const html = nav(7, 42);
    expect(html.match(/<a /g)).toHaveLength(10);
    expect(intelligencePageOf('/investments/intelligence/performance')).toBe('performance');
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(1);
    expect(html.match(/قريبًا/g)?.length).toBeGreaterThanOrEqual(1);
    expect(intelligencePageOf('/investments/intelligence/strategy-lab')).toBe('lab');
    expect(intelligencePageOf('/investments/intelligence/risk')).toBe('risk');
    expect(intelligencePageOf('/investments/intelligence/news')).toBe('news');
    expect(intelligencePageOf('/investments/intelligence/news/article-3')).toBe('news');
  });
  it('marks the current page, and disables portfolio and stock (not "coming soon") when there is none yet', () => {
    expect(nav(7, 42, '/investments/intelligence/stocks/42')).toMatch(/aria-current="page"[^>]*href="\/investments\/intelligence\/stocks\/42"|href="\/investments\/intelligence\/stocks\/42"[^>]*aria-current="page"/);
    const empty = intelligenceNavItems(null, null);
    expect(empty.filter((i) => i.to).map((i) => i.key)).toEqual(['center', 'news', 'scanner', 'lab', 'settings']);
    expect(empty.find((i) => i.key === 'risk')).toMatchObject({ planned: false, to: null, reason: expect.any(String) });
    expect(empty.find((i) => i.key === 'portfolio')).toMatchObject({ planned: false, reason: expect.any(String) });
    expect(intelligencePageOf('/investments/intelligence/portfolios/3')).toBe('portfolio');
    expect(intelligencePageOf('/investments/intelligence')).toBe('center');
    expect(intelligencePageOf('/investments/intelligence/settings')).toBe('settings');
    expect(intelligencePageOf('/investments/intelligence/scanner')).toBe('scanner');
    expect(intelligencePageOf('/investments/intelligence/scanner/stocks/5')).toBe('scanner');
  });
  it('old single-page links forward to the page that now holds them', () => {
    expect(legacyIntelligencePath(new URLSearchParams('portfolio=3&asset=9'))).toBe('/investments/intelligence/stocks/9');
    expect(legacyIntelligencePath(new URLSearchParams('portfolio=3'))).toBe('/investments/intelligence/portfolios/3');
    expect(legacyIntelligencePath(new URLSearchParams('portfolio=abc'))).toBeNull();
    expect(legacyIntelligencePath(new URLSearchParams(''))).toBeNull();
  });
  it('a route id must be a positive whole number', () => {
    expect([routeId('12'), routeId('0'), routeId('-3'), routeId('1.5'), routeId('1e3'), routeId('abc'), routeId(undefined)]).toEqual([12, null, null, null, null, null, null]);
  });
});

describe('Intelligence Settings (read-only)', () => {
  const center = (over: Partial<CommandCenter> = {}): CommandCenter =>
    ({
      totals: { portfolios: 2, value: '0.00', cash: '0.00', realized: '0.00', unrealized: '0.00', dividends: '0.00', openHoldings: 0 },
      metals: { gold: { grams: '0.000', invested: '0.00', value: '0.00' }, silver: { grams: '0.000', invested: '0.00', value: '0.00' } },
      portfolios: [
        { portfolioId: 1, name: 'محفظة أ', value: null, cash: '0.00', openHoldings: 0, findings: [], freshness: { live: 0, current: 0, aging: 0, stale: 0, unpriced: 0 }, alerts: { pending: 2, triggered: 1 }, limits: { stockWarning: '25.00', stockHigh: '40.00', sectorWarning: '50.00' } },
        { portfolioId: 2, name: 'محفظة ب', value: null, cash: '0.00', openHoldings: 0, findings: [], freshness: { live: 0, current: 0, aging: 0, stale: 0, unpriced: 0 }, alerts: { pending: 0, triggered: 0 }, limits: { stockWarning: '20.00', stockHigh: '35.00', sectorWarning: '45.00' } },
      ],
      market: { state: 'disabled', provider: null, providerName: null, dataType: null, securities: 0, lastRun: null },
      ...over,
    }) as CommandCenter;
  const ready = <T,>(data: T) => ({ state: 'ready' as const, data });
  const view = (props: Partial<Parameters<typeof IntelligenceSettingsView>[0]> = {}) =>
    render(createElement(IntelligenceSettingsView, { center: center(), notifications: ready({ inAppFinancial: true } as NotificationPreferences), ai: ready({ available: false, consented: false } as AiStatus), ...props }));

  it('shows each investment portfolio’s own limits and the values the calculations use', () => {
    const html = view();
    expect(html).toContain('محفظة أ');
    expect(html).toContain('السهم: تنبيه 25.00% · مرتفع 40.00% · القطاع: تنبيه 50.00%');
    expect(html).toContain('السهم: تنبيه 20.00% · مرتفع 35.00% · القطاع: تنبيه 45.00%');
    expect(html).toContain(`الفترة ${INDICATOR_SETTINGS.rsi.period} · مرتفع من ${INDICATOR_SETTINGS.rsi.high} · منخفض حتى ${INDICATOR_SETTINGS.rsi.low}`);
    expect(html).toContain(`${INDICATOR_SETTINGS.macd.fast} / ${INDICATOR_SETTINGS.macd.slow} / ${INDICATOR_SETTINGS.macd.signal}`);
    expect(html).toContain(`خلال ${LIVE_QUOTE_MAX_MINUTES} دقيقة`);
    expect(html).toContain(`اليدوي بعد ${MANUAL_PRICE_STALE_DAYS} يومًا · المزود بعد ${PROVIDER_QUOTE_STALE_DAYS} أيام`);
    expect(html).toContain('2 قيد الانتظار · 1 تحقق');
    expect(html).toContain('href="/investments/1"');
  });
  it('is read-only: no field, form or button, and it says so', () => {
    const html = view();
    expect(html).not.toMatch(/<(input|select|textarea|form|button)[\s>]/);
    expect(html.match(/للعرض فقط/g)?.length).toBeGreaterThanOrEqual(6);
  });
  it('says plainly when there is no provider, when notifications are off, and when a source could not be read', () => {
    expect(view()).toContain('يدوي: لا يوجد مزود أسعار مفعّل');
    expect(view({ notifications: ready({ inAppFinancial: false } as NotificationPreferences) })).toContain('متوقفة: لن تصلك تنبيهات الأسعار');
    const failed = view({ notifications: { state: 'error' }, ai: { state: 'loading' } });
    expect(failed).toContain('تعذرت القراءة');
    expect(failed).toContain('جارٍ التحميل');
    expect(view({ ai: ready({ available: true, consented: false } as AiStatus) })).toContain('متاح، ولم توافق على استخدامه بعد');
  });
});

describe('market scanner view', () => {
  const closes = Array.from({ length: 30 }, (_, i) => 100 - i);
  const bars = closes.map((close, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), close, volume: null }));
  const manual = { source: 'manual' as const, provider: null, dataType: 'manual' as const, sourceTimestamp: bars.at(-1)!.date, fetchedAt: null, ageDays: 0, freshness: 'current' as const, confidence: 'user_entered' as const };
  const scan = scanBars(bars);
  const data: ScannerResult = {
    calculatedAt: '2026-03-01T10:00:00.000Z',
    stocks: [
      { assetId: 1, portfolioId: 1, portfolioName: 'محفظة أ', name: 'سهم هابط', symbol: 'DOWN', held: true, observations: 30, lastDate: bars.at(-1)!.date, lastClose: '71.0000', provenance: manual, adjustedForCorporateActions: false, signals: scan.signals.map((x) => rateSignal(x, { assetId: 1, asOf: bars.at(-1)!.date, observations: 30, provenance: manual })), unavailable: scan.unavailable, liquidity: { available: false, reason: 'no_volume' } },
      { assetId: 2, portfolioId: 1, portfolioName: 'محفظة أ', name: 'سهم بلا أسعار', symbol: null, held: false, observations: 0, lastDate: null, lastClose: null, provenance: null, adjustedForCorporateActions: false, signals: [], unavailable: [], liquidity: { available: false, reason: 'too_few_prices', needed: 20, have: 0 } },
    ],
    totals: { stocks: 2, withSignals: 1, signals: scan.signals.length, withoutPrices: 1 },
    market: { state: 'disabled', provider: null, providerName: null, dataType: null, securities: 0, lastRun: null },
  };
  const html = render(createElement(ScannerView, { data, onRescan: () => undefined, rescanning: false }));
  it('lists each signal with its stock, type, direction, evidence, reason and price source, linking to its detail', () => {
    expect(html).toContain('سهم هابط · DOWN');
    expect(html).toContain('RSI في منطقة التشبع البيعي');
    expect(html).toContain('إشارة صاعدة');
    expect(html).toContain('أدلة متوسطة');
    expect(html).toContain('سعر يدوي');
    expect(html).toContain('href="/investments/intelligence/scanner/stocks/1"');
  });
  it('says plainly that only held and watched stocks are scanned without a provider, and which stocks have no prices', () => {
    expect(html).toContain('لا يوجد مزود أسعار مفعّل');
    expect(html).toContain('سهم بلا أسعار');
    expect(html).toContain('لا توجد أسعار مسجلة لهذا السهم بعد.');
    expect(html).toContain('مراقَب');
  });
  it('never calls a manual price live', () => {
    expect(html).not.toContain('لحظي');
  });
});

describe('signal detail view', () => {
  it('shows each signal with its values, date and limits, the missing data and the earlier signals (a share price has 4 decimals)', () => {
    const closes = [...Array.from({ length: 30 }, (_, i) => 100 - i), ...Array.from({ length: 8 }, (_, i) => 71 + i)];
    const bars = closes.map((close, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), close, volume: null }));
    const manual = { source: 'manual' as const, provider: null, dataType: 'manual' as const, sourceTimestamp: bars.at(-1)!.date, fetchedAt: null, ageDays: 0, freshness: 'current' as const, confidence: 'user_entered' as const };
    const scan = scanBars(bars.slice(0, 30));
    const stock = { assetId: 1, portfolioId: 1, portfolioName: 'محفظة أ', name: 'سهم أ', symbol: 'AAA', held: false, observations: 30, lastDate: bars[29]!.date, lastClose: '71.0000', provenance: manual, adjustedForCorporateActions: false, signals: scan.signals.map((x) => rateSignal(x, { assetId: 1, asOf: bars[29]!.date, observations: 30, provenance: manual })), unavailable: scan.unavailable, liquidity: { available: false as const, reason: 'no_volume' as const } };
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ToastProvider, null, createElement(MemoryRouter, null, createElement(SignalDetailView, { data: { calculatedAt: '2026-03-01T10:00:00.000Z', stock, history: pastSignals(bars) } })))),
    );
    expect(html).toContain('RSI في منطقة التشبع البيعي');
    expect(html).toContain('RSI (14)');
    expect(html).toContain('أدخلتها بنفسك');
    expect(html).toContain('ليست توقعًا');
    expect(html).toContain('حجم التداول: يحتاج حجم التداول');
    expect(html).toContain('إشارات سابقة وما تلاها');
    expect(html).toMatch(/تحرك السعر (في اتجاهها|عكسها)/);
    expect(html).toContain('href="/investments/intelligence/stocks/1"');
  });
});
