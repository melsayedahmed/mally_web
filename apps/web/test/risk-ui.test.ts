/** Risk & Exit Manager in the browser: actual vs hypothetical, the score's explanation and missing data, holdings, saved levels — Arabic and English. */
import { type RiskHolding, type RiskReport, holdingRisk, portfolioRiskScore, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { RiskView } from '../src/features/investments/risk';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

const settings = { stockWarning: '20.00', stockHigh: '30.00', sectorWarning: '40.00' };
const noVol = { available: false as const, reason: 'too_few' as const, observations: 1, medianGapDays: null, stepStdev: null, annualized: null };
const noDd = { available: false as const, reason: 'too_few' as const, percent: null, peakDate: null, troughDate: null, recoveryDate: null };
const manual = { source: 'manual' as const, provider: null, dataType: 'manual' as const, sourceTimestamp: '2026-11-06', fetchedAt: null, ageDays: 1, freshness: 'current' as const, confidence: 'user_entered' as const };

function holding(over: Partial<RiskHolding> & Pick<RiskHolding, 'assetId' | 'name'>): RiskHolding {
  const base = {
    symbol: null,
    sector: null,
    quantity: '100',
    averageCost: '50.0000',
    costBasis: '5000.00',
    marketValue: '4000.00',
    priced: true,
    unrealized: '-1000.00',
    unrealizedPercent: '-20.00',
    weight: '40.00',
    level: 'high' as const,
    price: '40.0000',
    provenance: manual,
    observations: 1,
    volatility: noVol,
    maxDrawdown: noDd,
    currentDrawdown: { available: false, peak: null, peakDate: null, last: null, percent: null },
    bearishSignals: [],
    technicalAssessed: false,
    support: { available: false as const, reason: 'too_few_prices' as const, needed: 20, have: 1 },
    liquidityDays: { available: false as const, reason: 'no_volume' as const },
    savedStops: [],
    savedTargets: [],
    ...over,
  };
  return {
    ...base,
    risk: over.risk ?? holdingRisk({ priced: base.priced, weight: base.weight, level: base.level, unrealizedPercent: base.unrealizedPercent, freshness: base.provenance?.freshness ?? null, bearishSignals: base.bearishSignals.length, annualVolatility: null, maxDrawdown: null }),
  };
}

function report(holdings: RiskHolding[], over: Partial<RiskReport> = {}): RiskReport {
  const score = portfolioRiskScore({
    openHoldings: holdings.length,
    pricedHoldings: holdings.filter((h) => h.priced).length,
    settings,
    largest: { name: holdings[0]!.name, weight: holdings[0]!.weight ?? '0' },
    sector: { complete: false, largest: null },
    unreliableWeight: '10.00',
    volatility: noVol,
    drawdown: { ...noDd, observations: 1 },
    technical: { stocksValue: '6000.00', assessedValue: '0.00', bearishValue: '0.00', bearishHoldings: 0 },
    liquidity: { days: holdings.map(() => null), worst: null },
  });
  return {
    portfolioId: 7,
    name: 'محفظة النمو',
    calculatedAt: '2026-11-07T10:00:00.000Z',
    asOf: '2026-11-07',
    value: '10000.00',
    cash: '4000.00',
    stocksValue: '6000.00',
    invested: '7100.00',
    unrealized: '-1100.00',
    openHoldings: holdings.length,
    elevatedHoldings: holdings.filter((h) => h.risk.level === 'high' || h.risk.level === 'critical').length,
    concentration: { largest: { assetId: holdings[0]!.assetId, name: holdings[0]!.name, weight: '40.00' }, top5Weight: '60.00', settings, largestSector: null, sectorsComplete: false },
    freshness: { live: 0, current: 2, aging: 0, stale: 0, unpriced: 1 },
    score,
    holdings,
    drawdown: { available: false, from: '2025-11-07', to: '2026-11-07', observations: 1, maxDrawdown: noDd, peakIndex: null, peakDate: null, currentIndex: null, current: null, recoveryNeeded: null, series: [] },
    market: { state: 'disabled', provider: null, providerName: null, dataType: null, securities: 0, lastRun: null },
    ...over,
  };
}

const render = (data: RiskReport) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ToastProvider, null, createElement(MemoryRouter, null, createElement(RiskView, { data })))));

const DATA = report([
  holding({ assetId: 1, name: 'سهم أ', symbol: 'AAA', savedStops: [{ alertId: 1, condition: 'price_below', price: '35.0000', enabled: true, triggered: false }], savedTargets: [{ alertId: 2, condition: 'price_above', price: '55.0000', enabled: true, triggered: false }] }),
  holding({ assetId: 2, name: 'سهم ب', symbol: 'BBB', marketValue: '2000.00', costBasis: '2000.00', unrealized: '0.00', unrealizedPercent: '0.00', weight: '20.00', level: null, price: '20.0000' }),
  holding({ assetId: 3, name: 'سهم بلا سعر', priced: false, price: null, provenance: null, weight: null, level: null, unrealized: null, unrealizedPercent: null, marketValue: '0.00', costBasis: '100.00' }),
]);

describe('Risk & Exit Manager view', () => {
  it('missing data is not low risk: no level below 60% coverage, each missing factor said, and a holding without a price is insufficient', () => {
    const html = render(DATA);
    expect(html).toContain('بيانات غير كافية');
    expect(html).toContain('فلا يُعطى مستوى');
    expect(html).toContain('ناقص: قيم مسجلة غير كافية');
    expect(html).toContain('ناقص: لا يوجد حجم تداول موثوق');
    expect(html).toContain('لا يوجد سعر لتقييمه');
    expect(html).toContain('خسارة غير محققة -20.00%');
    expect(html).toContain('لا تُختلق قيم تاريخية');
  });

  it('actual and hypothetical are kept apart; no order, trade, record or XP', () => {
    const html = render(DATA);
    expect(html).toContain('الأرقام الفعلية من سجلاتك');
    expect(html.match(/افتراضي/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html).toContain('لا يُنشأ أو يُنفذ أي أمر بيع');
    expect(html).toContain('لا يُفترض أن أرصدة محافظك النقدية متاحة للاستثمار');
    expect(html).toContain('لا يتنبأ بسلوك السوق الفعلي');
    expect(html).toContain('ATR غير متاح');
    expect(html).not.toMatch(/XP|نقاط خبرة/);
    expect(html).not.toContain('<form');
  });

  it('links each holding to Stock Deep Analysis and to the existing alerts; risk/reward from saved alerts, never assumed', () => {
    const html = render(DATA);
    expect(html).toContain('href="/investments/intelligence/stocks/1"');
    expect(html).toContain('href="/investments/7?tab=alerts"');
    // (55 − 40) ÷ (40 − 35) = 3
    expect(html).toContain('1 : 3.00');
    expect(html).toContain('لا يوجد وقف خسارة محدد');
  });

  it('a stress scenario runs on the priced holdings with cash unchanged (10% by default)', () => {
    const html = render(DATA);
    // 6000 of stocks × 10% = 600 of 10000 → −6.00%
    expect(html).toContain('−6.00%');
    expect(html).toContain('1 سهم بدون سعر لم يدخل في السيناريو');
  });

  it('English: every fixed text translated; only the user’s own names stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(DATA);
    for (const x of ['Insufficient data', 'Risk per stock', 'Exit planning (hypothetical)', 'Position sizing (hypothetical)', 'Market stress scenarios (hypothetical)', 'Stop-loss', 'Take-profit', 'Drawdown', 'cash wallets', 'investment portfolio']) expect(html, x).toContain(x);
    // The existing price-source line's labels are set when the shared module loads (the app reloads on a language
    // change), so in this test they were loaded in Arabic: they are left out, as the assets page test does for charts.
    const visible = html
      .replace(/<svg[\s\S]*?<\/svg>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/سهم بلا سعر|سهم أ|سهم ب|محفظة النمو/g, '')
      .replace(/حديث|سعر يدوي/g, '');
    expect(visible).not.toMatch(/[؀-ۿ]/);
  });
});
