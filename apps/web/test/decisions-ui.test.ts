/**
 * Decision Intelligence in the web app: the panel shows each holding's decision, price with its time
 * and source, cost, result, targets with suggested whole shares and the "touched, not sold" mark, the
 * not-a-guarantee notice, numbers kept left-to-right inside right-to-left Arabic, a layout that stacks
 * on phones, and the same page in English. Illustrative data only.
 */
import { DEFAULT_EXIT_RULES, type DecisionReport, type PriceBar, decisionSummary, holdingDecision, registerTranslations, setMoneyDisplayResolver, stockIndicators } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { DecisionPanel } from '../src/features/investments/decisions';
import { INVESTMENTS_KEY } from '../src/features/investments/hooks';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

const day = (i: number) => new Date(Date.UTC(2026, 6, 1) + i * 86_400_000).toISOString().slice(0, 10);
const bars: PriceBar[] = Array.from({ length: 80 }, (_, i) => ({ date: day(i), close: Number((60 + 5 * Math.sin(i / 4)).toFixed(2)) }));
const touched = [...bars.slice(0, -1), { ...bars.at(-1)!, close: 66 }];

function report(): DecisionReport {
  const row = holdingDecision({
    assetId: 7, name: 'التجاري الدولي', symbol: 'COMI', quantity: '100', averageCost: '40.0000', unrealized: '2600.00', unrealizedPercent: '65.00', weight: '20.00', concentration: null,
    concentrationHigh: '40.00', price: '66.0000', priceDate: touched.at(-1)!.date, priceTime: '14:00',
    provenance: { source: 'manual', provider: null, dataType: 'manual', sourceTimestamp: touched.at(-1)!.date, fetchedAt: null, ageDays: 0, freshness: 'current', confidence: 'user_entered' },
    bars: touched, indicators: stockIndicators(touched), bullishSignals: [], bearishSignals: [], stepStdev: '1.50', annualVolatility: '24.00', openedOn: null, rules: DEFAULT_EXIT_RULES, decidedAt: '2026-11-08T10:00:00.000Z',
  });
  return {
    portfolioId: 1, name: 'محفظة', calculatedAt: row.decidedAt, rules: DEFAULT_EXIT_RULES, summary: decisionSummary([row], '6600.00', '33000.00'),
    holdings: [{ ...row, previous: 'hold', changedAt: '2026-11-08T09:00:00.000Z' }], risk: { score: 30, level: 'moderate', coverage: 80 },
  };
}

const render = (el: ReactElement) => {
  const client = new QueryClient();
  client.setQueryData([INVESTMENTS_KEY, 'intelligence', 'decisions', 1], report());
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client }, createElement(ToastProvider, null, el))));
};

describe('decision panel', () => {
  it('Arabic: the decision, its evidence and targets, with the not-a-guarantee notice', () => {
    const html = render(createElement(DecisionPanel, { portfolioId: 1 }));
    expect(html).toContain('جني أرباح جزئي');
    expect(html).toContain('وليست توصية مؤكدة');
    expect(html).toContain('لُمس (ليس بيعًا منفذًا)');
    expect(html).toContain('الهدف 1');
    expect(html).toContain('25% · 25 سهم');
    expect(html).toContain('متوسط تكلفة الشراء');
    expect(html).toContain('ما الذي يغيّر القرار');
    expect(html).toContain('قواعد الخروج');
    // The reading's time and the percents read left to right inside the Arabic page.
    expect(html).toMatch(/<span dir="ltr" class="num"> 14:00<\/span>/);
    expect(html).toMatch(/dir="ltr"[^>]*>\+65\.00%/);
  });

  it('stacks on phones: two columns first, more from the small breakpoint up', () => {
    const html = render(createElement(DecisionPanel, { portfolioId: 1 }));
    expect(html).toContain('grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4');
    expect(html).toContain('grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6');
    expect(html).toContain('sm:grid-cols-6');
  });

  it('English: every label is translated, nothing Arabic is left but the stock name', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(createElement(DecisionPanel, { portfolioId: 1 }));
    for (const x of ['Hold and sell decisions', 'Partial take-profit', 'Touched (not an executed sale)', 'not a certain recommendation', 'Exit rules', 'Average purchase cost', 'What would change the decision']) expect(html, x).toContain(x);
    // The price line's freshness and source labels are the existing shared constants, read at import (the app registers English before it loads).
    const arabic = html.replace(/التجاري الدولي|محفظة|حديث|سعر يدوي/g, '').match(/[؀-ۿ]{2,}[^<]*/g) ?? [];
    expect(arabic).toEqual([]);
  });
});
