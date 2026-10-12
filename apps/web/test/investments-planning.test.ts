/**
 * Goals, the realized report link and concentration (static markup): a goal
 * card states current / target / remaining / percent with an accessible
 * progress bar and never shows an unmeasurable goal as zero; the
 * concentration section names each alert's holding, share, threshold,
 * portfolio and price freshness, discloses missing prices and unclassified
 * sectors, and says it is not advice. Interaction is checked in a browser.
 */
import { type ConcentrationReport, type InvestmentConcentrationView, type InvestmentGoal, type InvestmentPortfolioDetail, concentrationReport } from '@pfm/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { AllocationSection } from '../src/features/investments/allocation';
import { GoalCard, timeLeft } from '../src/features/investments/goals';
import { realizedCsvUrl } from '../src/features/investments/hooks';

function wrap(el: ReactElement, setup: (qc: QueryClient) => void = () => undefined): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  setup(qc);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, el))));
}

const goal = (over: Partial<InvestmentGoal> = {}): InvestmentGoal => ({
  id: 1,
  name: 'محفظة 100 ألف',
  goalType: 'portfolio_value',
  targetAmount: '100000.00',
  targetDate: '2026-12-31',
  startDate: null,
  dividendPeriod: null,
  notes: null,
  status: 'active',
  state: 'active',
  lockedAt: null,
  lockedAmount: null,
  portfolios: [{ id: 7, name: 'طويلة الأجل', archived: false }],
  allPortfolios: false,
  progress: { current: '62500.00', target: '100000.00', remaining: '37500.00', percent: '62.50', bar: 62.5, reached: false, daysLeft: 80 },
  basis: 'القيمة الحالية للمحفظة كما في صفحتها.',
  caveats: [],
  measuredAt: '2026-10-12',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('goal card', () => {
  it('current, target, remaining, percent, an accessible progress bar, the scope and time left', () => {
    const html = wrap(createElement(GoalCard, { goal: goal(), onEdit: () => undefined }));
    for (const text of ['محفظة 100 ألف', 'قيمة محفظة', 'طويلة الأجل', '62,500.00', '100,000.00', '37,500.00', '62.5%', 'متبقٍ', 'نشط', 'كيف يُحسب؟']) expect(html, text).toContain(text);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="63"');
  });

  it('completed while reached (lockable), locked shows the amount then; unmeasurable is never zero; caveats are listed', () => {
    const reached = wrap(createElement(GoalCard, { goal: goal({ state: 'completed', progress: { ...goal().progress, current: '101000.00', remaining: '0.00', percent: '101.00', bar: 100, reached: true } }), onEdit: () => undefined }));
    expect(reached).toContain('مكتمل');
    expect(reached).toContain('بلغ المستهدف');
    expect(reached).toContain('قد يتغير مع الأسعار');
    const locked = wrap(createElement(GoalCard, { goal: goal({ status: 'locked', state: 'completed', lockedAt: '2026-09-01T10:00:00Z', lockedAmount: '101000.00' }), onEdit: () => undefined }));
    expect(locked).toContain('مثبّت كمُنجز');
    expect(locked).toContain('101,000.00');
    const none = wrap(createElement(GoalCard, { goal: goal({ progress: { current: null, target: '100000.00', remaining: null, percent: null, bar: 0, reached: false, daysLeft: null }, caveats: ['محفظة واحدة بتقييم يدوي بدون قيمة مسجلة بعد — غير محسوبة.'] }), onEdit: () => undefined }));
    expect(none).toContain('غير متاح');
    expect(none).not.toContain('>0%<');
    expect(none).toContain('aria-valuetext="غير متاح"');
    expect(none).toContain('بدون قيمة مسجلة بعد');
  });

  it('time left in words', () => {
    expect(timeLeft(null)).toBeNull();
    expect(timeLeft(0)).toBe('الموعد اليوم');
    expect(timeLeft(1)).toBe('متبقٍ 1 يوم');
    expect(timeLeft(30)).toBe('متبقٍ 30 يوماً');
    expect(timeLeft(-5)).toBe('انتهى الموعد منذ 5 أيام');
    expect(timeLeft(365)).toBe('متبقٍ 12 شهراً تقريباً');
  });
});

describe('realized report export', () => {
  it('the CSV link carries exactly the report filters', () => {
    expect(realizedCsvUrl({})).toBe('/api/investments/realized/export.csv');
    expect(realizedCsvUrl({ portfolioId: 3, assetId: 9, from: '2026-01-01', to: '2026-06-30', result: 'loss' })).toBe('/api/investments/realized/export.csv?portfolioId=3&assetId=9&from=2026-01-01&to=2026-06-30&result=loss');
    expect(realizedCsvUrl({ result: 'all' })).toBe('/api/investments/realized/export.csv');
  });
});

describe('concentration section', () => {
  const report: ConcentrationReport = concentrationReport(
    [
      { assetId: 1, name: 'سهم أ', symbol: 'TSTA', sector: 'بنوك', marketValue: '4500.00', costBasis: '4000.00', priced: true, stale: false, priceDate: '2026-10-01', priceSource: 'manual' },
      { assetId: 2, name: 'سهم ب', symbol: null, sector: null, marketValue: '2000.00', costBasis: '2000.00', priced: true, stale: true, priceDate: '2026-08-01', priceSource: 'manual' },
      { assetId: 3, name: 'سهم ج', symbol: null, sector: null, marketValue: '1000.00', costBasis: '1000.00', priced: false, stale: false, priceDate: null, priceSource: null },
    ],
    '3500.00',
    { stockWarning: '25.00', stockHigh: '40.00', sectorWarning: '50.00' },
  );
  const detail = {
    portfolio: { id: 7, name: 'طويلة الأجل', status: 'active', valuationMode: 'holdings', concentrationLimit: '25.00', concentrationHighLimit: '40.00', sectorLimit: '50.00' },
    allocation: { stocksWeight: '65.00', cashWeight: '35.00', stocksValue: '6500.00', cash: '3500.00', items: [] },
    concentration: report,
  } as unknown as InvestmentPortfolioDetail;
  const view: InvestmentConcentrationView = {
    portfolioId: 7,
    report,
    checked: true,
    alerts: [
      {
        id: 11,
        portfolioId: 7,
        portfolioName: 'طويلة الأجل',
        scope: 'stock',
        key: '1',
        label: 'سهم أ',
        level: 'high',
        weight: '45.00',
        threshold: '40.00',
        state: 'open',
        priceDate: '2026-10-01',
        stale: false,
        complete: false,
        message: 'سهم «سهم أ» يمثل 45.00% من محفظة «طويلة الأجل»، متجاوزاً حد التركّز الذي حددته (40.00%).',
        detectedAt: '2026-10-12T08:00:00Z',
        checkedAt: '2026-10-12T08:00:00Z',
        acknowledgedAt: null,
        resolvedAt: null,
      },
    ],
  };

  it('alerts with holding, share, threshold, portfolio and freshness; overview; disclosures; not advice', () => {
    const html = wrap(createElement(AllocationSection, { detail }), (qc) => qc.setQueryData(['investments', 'concentration', 7], view));
    for (const text of [
      '1 تنبيه تركّز نشط',
      'سهم «سهم أ» يمثل 45.00% من محفظة «طويلة الأجل»، متجاوزاً حد التركّز الذي حددته (40.00%).',
      'تركّز مرتفع',
      'تم الاطلاع',
      'بيانات ناقصة',
      'أكبر مركز',
      '45.00%',
      'أكبر قطاع',
      'بنوك',
      'أكبر 5 مراكز معاً',
      'بلا سعر حالي موثوق',
      'مستبعد من النسب: سهم ج',
      'سهم بسعر قديم',
      'سهم بدون قطاع',
      'وليست توصية بالبيع أو الشراء',
      'الأسهم المسعّرة + النقدية',
    ]) {
      expect(html, text).toContain(text);
    }
  });

  it('numeric table cells on the new pages keep the RTL alignment', () => {
    for (const file of ['../src/pages/RealizedReportPage.tsx', '../src/features/investments/goals.tsx', '../src/features/investments/allocation.tsx']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).not.toMatch(/<td className="num (?!\[direction:rtl\])/);
      // Table scroll wrappers are positioned so screen-reader-only captions never widen the page.
      for (const m of src.matchAll(/className="([^"]*overflow-x-auto[^"]*)"/g)) if (src.includes('<table')) expect(m[1], file).toMatch(/relative|max-w-full/);
    }
  });
});
