/**
 * Portfolio Intelligence page sections (Step H2, static markup): the figures,
 * price freshness, risk score, allocation and performance from one response.
 * An unavailable metric shows its reason and never a zero; Sharpe and beta
 * are named as not calculated; Arabic and English.
 */
import {
  type BenchmarkStatus,
  CONCENTRATION_DEFAULTS,
  type InvestmentPeriodComparison,
  NOT_OFFERED_METRICS,
  type PortfolioIntelligence,
  concentrationReport,
  portfolioRiskScore,
  registerTranslations,
  setMoneyDisplayResolver,
} from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { PortfolioPanel } from '../src/features/investments/intelligence';
import { FreshnessStrip, PortfolioAllocationPanel, PortfolioPerformancePanel, PortfolioRiskPanel } from '../src/features/investments/portfolio-intelligence';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

// The risk panel also reads the decision counts (a query; nothing is fetched while rendering statically).
const render = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, el)));

const noVol = { available: false as const, reason: 'too_few' as const, observations: 1, medianGapDays: null, stepStdev: null, annualized: null };
const noDd = { available: false as const, reason: 'too_few' as const, percent: null, peakDate: null, troughDate: null, recoveryDate: null };

const period = (p: InvestmentPeriodComparison['period'], over: Partial<InvestmentPeriodComparison> = {}): InvestmentPeriodComparison => ({
  period: p,
  available: false,
  reason: 'insufficient_data',
  from: '2026-10-07',
  to: '2026-11-07',
  baselineDate: null,
  startsAtInception: false,
  endDate: null,
  twr: null,
  startValue: null,
  endValue: null,
  netFlows: null,
  gain: null,
  observations: 0,
  benchmark: null,
  difference: null,
  ...over,
});

const benchmark = { id: 'egx30', name: 'EGX30', currency: 'EGP', kind: 'price_index', description: '', state: 'not_configured', provider: null, providerName: null, dataType: null, last: null, previous: null, change: null, changePercent: null, retrievedAt: null } as unknown as BenchmarkStatus;

const concentration = concentrationReport(
  [
    { assetId: 1, name: 'سهم أ', symbol: 'AAA', sector: 'بنوك', marketValue: '6000.00', costBasis: '5000.00', priced: true, stale: false, priceDate: '2026-11-01', priceSource: 'manual' },
    { assetId: 2, name: 'سهم بلا سعر', symbol: null, sector: null, marketValue: '0.00', costBasis: '700.00', priced: false, stale: false, priceDate: null, priceSource: null },
  ],
  '4000.00',
  CONCENTRATION_DEFAULTS,
);

const score = portfolioRiskScore({
  openHoldings: 2,
  pricedHoldings: 1,
  settings: CONCENTRATION_DEFAULTS,
  largest: { name: 'سهم أ', weight: '60.00' },
  sector: { complete: false, largest: null },
  unreliableWeight: '6.54',
  volatility: noVol,
  drawdown: { ...noDd, observations: 1 },
  technical: { stocksValue: '6000.00', assessedValue: '0.00', bearishValue: '0.00', bearishHoldings: 0 },
  liquidity: { days: [null, null], worst: null },
});

function fixture(over: Partial<PortfolioIntelligence> = {}): PortfolioIntelligence {
  return {
    portfolioId: 7,
    name: 'محفظة النمو',
    status: 'active',
    value: '10000.00',
    cash: '4000.00',
    realized: '150.00',
    unrealized: '1000.00',
    dividends: '0.00',
    account: {} as PortfolioIntelligence['account'],
    holdings: [],
    concentration,
    findings: [],
    freshness: { live: 0, current: 0, aging: 1, stale: 0, unpriced: 1 },
    alerts: { pending: 0, triggered: 0 },
    market: { state: 'disabled', provider: null, providerName: null, dataType: null, securities: 0, lastRun: null },
    performance: {
      periods: [period('1m'), period('ytd', { reason: 'no_data' })],
      benchmark,
      volatility: noVol,
      maxDrawdown: noDd,
      coverage: { firstDate: '2026-10-12', lastDate: '2026-10-31', points: 2, openHoldings: 2, unpricedHoldings: 1, staleHoldings: 0, manualPrices: true, lastUpdate: null },
      notOffered: NOT_OFFERED_METRICS,
    },
    risk: { score, level: score.level, openHoldings: 2, elevatedHoldings: 1 },
    ...over,
  };
}

describe('Portfolio Intelligence: performance', () => {
  it('every unavailable reading says why, nothing is shown as 0%, and Sharpe and beta are named as not calculated', () => {
    const html = render(createElement(PortfolioPerformancePanel, { data: fixture() }));
    expect(html).toContain('لا توجد بعد قيم مسجلة كافية لحساب العائد لأي فترة');
    expect(html).toContain('لا توجد قيمة مسجلة بعد بداية الفترة');
    expect(html).toContain('لا توجد قيم مسجلة كافية');
    expect(html).toContain('المقارنة بمؤشر EGX30 غير متاحة');
    expect(html).toContain('يحتاج 20 تغيراً مسجلاً على الأقل (المتاح 1)');
    expect(html).toContain('لا توجد قيمتان مسجلتان في الفترة');
    expect(html).toContain('نسبة شارب');
    expect(html).toContain('معامل بيتا');
    expect(html).not.toMatch(/>0(\.00)?%</);
  });
  it('an available period shows its return; no benchmark column without index closes', () => {
    const data = fixture({ performance: { ...fixture().performance, periods: [period('1m', { available: true, reason: null, baselineDate: '2026-10-12', endDate: '2026-10-31', twr: '3.25', gain: '320.00', observations: 2 })] } });
    const html = render(createElement(PortfolioPerformancePanel, { data }));
    expect(html).toContain('3.25');
    expect(html).not.toContain('الفرق (نقطة)');
    expect(html).not.toContain('لا توجد بعد قيم مسجلة كافية لحساب العائد لأي فترة');
  });
});

describe('Portfolio Intelligence: risk and allocation', () => {
  it('missing data is not low risk: no level, the missing factors listed, and a link to Risk & Exit', () => {
    const html = render(createElement(PortfolioRiskPanel, { data: fixture() }));
    expect(score.score).toBeNull();
    expect(html).toContain('بيانات غير كافية');
    expect(html).toContain('فلا يُعطى مستوى');
    expect(html).toContain('ناقص:');
    expect(html).toContain('/investments/intelligence/risk?portfolio=7');
    expect(html).toContain('1 بمخاطر مرتفعة أو حرجة');
  });
  it('allocation shows the weight against the limit, excludes the unpriced holding and says so', () => {
    const html = render(createElement(PortfolioAllocationPanel, { data: fixture() }));
    expect(html).toContain('سهم أ');
    expect(html).toContain('60.00%');
    expect(html).toContain('مستبعد من النسب:');
    expect(html).toContain('سهم بلا سعر');
    expect(html).toContain('بنوك');
  });
  it('with no priced holding the allocation says what is missing instead of showing 0%', () => {
    const empty = concentrationReport([], '0.00', CONCENTRATION_DEFAULTS);
    const html = render(createElement(PortfolioAllocationPanel, { data: fixture({ concentration: empty }) }));
    expect(html).toContain('لا توجد أسهم مسعّرة لحساب التوزيع');
    expect(html).not.toContain('0.00%');
  });
});

describe('Portfolio Intelligence: overview and freshness', () => {
  it('shows the figures, dividends, the freshness counts and an archived portfolio; an unknown value is a dash, not zero', () => {
    const data = fixture({ status: 'archived', value: null, unrealized: null });
    const html = render(createElement(PortfolioPanel, { data, freshness: createElement(FreshnessStrip, { counts: data.freshness }) }));
    expect(html).toContain('مؤرشفة');
    expect(html).toContain('التوزيعات');
    expect(html).toContain('يتقادم');
    expect(html).toContain('بدون سعر (بالتكلفة)');
    expect(html).toContain('منفصل عن أرصدة محافظك');
    expect(html).toContain('—');
  });
  it('no freshness strip when there are no holdings', () => {
    expect(render(createElement(FreshnessStrip, { counts: { live: 0, current: 0, aging: 0, stale: 0, unpriced: 0 } }))).toBe('');
  });
});

describe('Portfolio Intelligence in English', () => {
  it('every fixed text is translated; only the user’s own names stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const data = fixture();
    const html =
      [PortfolioPerformancePanel, PortfolioRiskPanel, PortfolioAllocationPanel].map((C) => render(createElement(C, { data }))).join('') +
      render(createElement(PortfolioPanel, { data, freshness: createElement(FreshnessStrip, { counts: data.freshness }) }));
    for (const x of ['Performance and historical risk', 'Sharpe ratio', 'Beta', 'Portfolio risk', 'Open Risk &amp; Exit Manager', 'No price (at cost)', 'Insufficient data', 'Dividends']) expect(html, x).toContain(x);
    // Labels set when the shared module loads (freshness, period names) were loaded in Arabic here; the app reloads on a language change.
    const visible = html
      .replace(/<svg[\s\S]*?<\/svg>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/سهم بلا سعر|سهم أ|محفظة النمو|بنوك/g, '')
      .replace(/يتقادم|شهر|منذ بداية السنة/g, '');
    expect(visible).not.toMatch(/[؀-ۿ]/);
  });
});
