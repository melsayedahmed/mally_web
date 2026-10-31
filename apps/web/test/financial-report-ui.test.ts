/** The financial reports page in Arabic and English: every section, the unknown-data notice, the incomplete corrected rate and the reconciliation badge. */
import {
  CASH_FLOW_LINE_LABELS,
  CASH_FLOW_LINE_SECTION,
  CASH_FLOW_LINES,
  FINANCIAL_EXPENSE_KIND_LABELS,
  FINANCING_COST_LABELS,
  type FinancialReports,
  initialSelectedPeriod,
  registerTranslations,
  setMoneyDisplayResolver,
  tIn,
} from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { FinancialReportPage } from '../src/pages/FinancialReportPage';
import { PeriodProvider } from '../src/state/period';

const zero = { amount: '0.00', count: 0 };
const DATA: FinancialReports = {
  headline: { income: '30000.00', consumption: '14000.00', obligations: '800.00', investingNet: '0.00', cashNet: '29200.00', correctedSavingsPercent: '92.33' },
  previous: { income: '25000.00', consumption: '15000.00', obligations: '800.00', investingNet: '-500.00', cashNet: '20000.00', correctedSavingsPercent: '80.00' },
  range: { start: '2026-10-01', end: '2026-10-31' },
  consumption: {
    consumption: '2000.00',
    installmentPrincipal: '12000.00',
    total: '14000.00',
    byCategory: [{ categoryId: 5, name: 'أكل', consumption: '2000.00', installmentPrincipal: '12000.00', total: '14000.00' }],
    excluded: [{ kind: 'association_contribution', amount: '1000.00', count: 1 }],
  },
  accrual: {
    kinds: [
      { kind: 'consumption', amount: '2000.00', count: 2 },
      { kind: 'association_contribution', amount: '1000.00', count: 1 },
      { kind: 'unknown', amount: '300.00', count: 1 },
    ],
    total: '3300.00',
    unknown: { amount: '300.00', count: 1 },
  },
  cashFlow: {
    lines: CASH_FLOW_LINES.map((line) => ({ line, section: CASH_FLOW_LINE_SECTION[line], inflow: line === 'income' ? '30000.00' : '0.00', outflow: line === 'card_repayment' ? '800.00' : '0.00', count: line === 'income' || line === 'card_repayment' ? 1 : 0 })),
    sections: [
      { section: 'operating', inflow: '30000.00', outflow: '0.00', net: '30000.00' },
      { section: 'investing', inflow: '0.00', outflow: '0.00', net: '0.00' },
      { section: 'financing', inflow: '0.00', outflow: '800.00', net: '-800.00' },
      { section: 'unclassified', inflow: '0.00', outflow: '0.00', net: '0.00' },
    ],
    net: '29200.00',
    internalTransfers: { amount: '5000.00', count: 2 },
    cardLedger: zero,
    externalCardPayments: { amount: '1380.00', count: 1 },
    reconciliation: { walletMovementsNet: '29200.00', reportNet: '29200.00', difference: '0.00' },
  },
  savingsRate: { income: '30000.00', currentExpenses: '3300.00', currentPercent: '89.00', correctedExpenses: '2300.00', correctedPercent: '92.33', incomplete: true },
  financingCosts: { kinds: [{ kind: 'gold_sale_fees', amount: '400.00', count: 1 }], total: '400.00' },
};

function render() {
  const qc = new QueryClient();
  const p = initialSelectedPeriod(null);
  qc.setQueryData(['reports', 'financial', 'month', p.year, p.month, {}], DATA);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PeriodProvider, null, createElement(FinancialReportPage)))),
  );
}

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('financial reports page', () => {
  it('headline: the six figures, change from last month (lower consumption is good), tabs, explanations, phone-first grid', () => {
    const html = render();
    expect(html).toContain('data-headline');
    for (const s of ['الدخل', 'الاستهلاك الفعلي', 'الالتزامات المالية المدفوعة', 'صافي حركات الاستثمار', 'صافي التدفق النقدي', 'صافي الثروة']) expect(html).toContain(s);
    expect(html).toMatch(/text-emerald-600[^>]*data-change[^>]*>▼/); // consumption fell: good
    expect(html).toContain('كالشهر السابق'); // obligations unchanged
    expect(html).toContain('data-reports-tabs');
    expect((html.match(/data-explain/g) ?? []).length).toBe(4);
    expect(html).toContain('grid grid-cols-2 gap-3 lg:grid-cols-3'); // two per row on a phone
    expect(html).toContain('overflow-x-auto'); // wide tables scroll inside their card, never the page
  });

  it('Arabic: all sections, unknown notice, incomplete corrected rate, reconciled', () => {
    const html = render();
    for (const s of ['تقرير الاستهلاك', 'المصروفات حسب طبيعتها (أساس الاستحقاق)', 'التدفق النقدي الحقيقي', 'تكلفة التمويل والرسوم', 'نسبة الادخار المصححة', 'غير مكتملة', 'مطابق', 'سداد البطاقات', 'مصاريف بيع الذهب والفضة'])
      expect(html).toContain(s);
    expect(html).toContain('data-unknown-notice');
    expect(html).toContain('92.33%');
    expect(html).toContain('89.00%');
  });

  it('English: the same page fully translated', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render();
    for (const s of ['True cash flow', 'Consumption report', 'Corrected savings rate', 'Incomplete', 'Card repayments', 'Gold and silver sale fees', 'Reconciliation with wallet movements:']) expect(html).toContain(s);
    expect(html).not.toMatch(/التدفق النقدي|تقرير الاستهلاك/);
  });

  it('every report label has an English translation', () => {
    registerTranslations('en', en);
    for (const label of [...Object.values(FINANCIAL_EXPENSE_KIND_LABELS), ...Object.values(CASH_FLOW_LINE_LABELS), ...Object.values(FINANCING_COST_LABELS)])
      expect(tIn('en', label), label).not.toBe(label);
  });
});
