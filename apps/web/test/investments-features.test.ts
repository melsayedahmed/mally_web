/**
 * Stock page UI (static markup): the performance summary states unavailable
 * data in words (no zeros), gains / losses carry a sign and an arrow, numbers
 * and tickers are isolated left-to-right inside the RTL page, and numeric
 * table cells keep the page's alignment. Interaction (charts, menus, alerts,
 * 390px / 1366px, both themes) is checked in a real browser against the app.
 */
import type { InvestmentPortfolioDetail } from '@pfm/shared';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { alertRuleText } from '../src/features/investments/alerts';
import { PerformanceSummary } from '../src/features/investments/summary';
import { ChangeText, PercentPill } from '../src/features/investments/ui';

const figures = {
  valuationMode: 'holdings',
  value: '23533.00',
  valueSource: 'holdings',
  valuationDate: null,
  cash: '15333.00',
  subscriptionFunds: '0.00',
  holdingsValue: '8200.00',
  costBasis: '5809.00',
  contributions: '20000.00',
  withdrawals: '0.00',
  netInvested: '20000.00',
  realized: '987.00',
  unrealized: '2391.00',
  dividends: '180.00',
  feesPaid: '76.00',
  taxesPaid: '20.00',
  standaloneCosts: '25.00',
  pricedHoldingsValue: '7200.00',
  unpricedCost: '1000.00',
  totalReturn: '3533.00',
  returnPercent: '17.67',
  unpricedHoldings: 1,
  staleHoldings: 0,
};

const detail = (over: Partial<InvestmentPortfolioDetail> = {}) =>
  ({
    portfolio: { id: 1, name: 'محفظة', valuationMode: 'holdings', fundingMode: 'standalone', status: 'active', concentrationLimit: '25.00' },
    figures,
    holdings: [{ open: true }, { open: true }],
    sales: [{ transactionId: 4 }],
    performance: [
      { date: '2026-01-01', value: '20000.00', netInvested: '20000.00' },
      { date: '2026-06-01', value: '23533.00', netInvested: '20000.00' },
    ],
    dayChange: { available: false, value: null, percent: null, date: null, previousDate: null, reason: 'manual_prices' },
    ...over,
  }) as unknown as InvestmentPortfolioDetail;

const render = (d: InvestmentPortfolioDetail) => renderToStaticMarkup(createElement(PerformanceSummary, { detail: d }));

describe('performance summary', () => {
  it('shows the market value of priced holdings, discloses the unpriced one and explains the return', () => {
    const html = render(detail());
    for (const text of ['القيمة السوقية للأسهم', '7,200.00', 'تكلفة الأسهم المتبقية', '5,809.00', 'غير محققة', '2,391.00', 'محققة', '987.00', 'من 1 عملية بيع', 'العائد الكلي', '+17.67%']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('1 سهم بدون سعر');
    expect(html).toContain('كيف تُحسب هذه الأرقام؟');
    expect(html).toContain('ليس سنوياً');
    // Unrealized % is of the priced cost only: 2,391 ÷ (5,809 − 1,000) = 49.72%.
    expect(html).toContain('+49.72%');
    expect(html).toMatch(/aria-label="قيمة المحفظة من/);
  });

  it("today's change is 'غير متاح' with its reason — never a zero — unless provider quotes allow it", () => {
    const off = render(detail());
    expect(off).toContain('غير متاح');
    expect(off).toContain('الأسعار الحالية يدوية');
    const on = render(detail({ dayChange: { available: true, value: '-150.00', percent: '-1.50', date: '2026-10-11', previousDate: '2026-10-08', reason: null } }));
    expect(on).toContain('150.00');
    expect(on).toContain('−1.50%');
  });

  it('manual valuation: no per-share unrealized figure; too little history: no line', () => {
    const html = render(
      detail({ portfolio: { id: 1, name: 'محفظة', valuationMode: 'manual', fundingMode: 'standalone', status: 'active', concentrationLimit: '25.00' } as never, figures: { ...figures, unrealized: null, valuationMode: 'manual' } as never, performance: [] }),
    );
    expect(html).toContain('غير متاح في التقييم اليدوي');
    expect(html).not.toMatch(/aria-label="قيمة المحفظة من/);
    expect(html).toContain('بعد تسجيل عمليات أو أسعار في تاريخين مختلفين');
  });
});

describe('signs, arrows and direction', () => {
  it('gains and losses carry a sign and an arrow, not colour alone; numbers are LTR-isolated', () => {
    const loss = renderToStaticMarkup(createElement(ChangeText, { value: '-12.50', bare: true }));
    expect(loss).toContain('−12.50');
    expect(loss).toContain('lucide-arrow-down-right');
    const gain = renderToStaticMarkup(createElement(ChangeText, { value: '7.00' }));
    expect(gain).toContain('+7.00');
    expect(gain).toContain('lucide-arrow-up-right');
    const pill = renderToStaticMarkup(createElement(PercentPill, { percent: '-3.10' }));
    expect(pill).toContain('dir="ltr"');
    expect(pill).toContain('−3.10%');
  });

  it('alert rules read in Arabic with exact prices', () => {
    expect(alertRuleText({ condition: 'price_above', targetPrice: '90.0000', referencePrice: null, changePercent: null })).toBe('السعر يصل إلى أو يتجاوز 90.00 ج.م');
    expect(alertRuleText({ condition: 'change_down', targetPrice: '87.7500', referencePrice: '100.0000', changePercent: '12.25' })).toBe('انخفاض 12.25% من 100.00 ← 87.75 ج.م');
  });

  it('numeric table cells keep the RTL page alignment (the LTR .num class is isolated to the digits)', () => {
    for (const file of ['holdings.tsx', 'transactions.tsx', 'price-chart.tsx']) {
      const src = readFileSync(new URL(`../src/features/investments/${file}`, import.meta.url), 'utf8');
      expect(src).not.toMatch(/<td className="num (?!\[direction:rtl\])/);
    }
  });
});
