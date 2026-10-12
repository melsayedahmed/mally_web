/**
 * Corporate actions history (static markup, illustrative data): every type
 * and state is labelled in words (not colour alone), cash dividends link to
 * the portfolio's dividends tab, the terms and impact come from the server,
 * filters cover portfolio / stock / type / status / dates, and numeric cells
 * keep the RTL alignment. Interaction is checked in a browser.
 */
import type { CorporateActionsView } from '@pfm/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { CorporateActionsPanel } from '../src/features/investments/corporate-actions';

const view: CorporateActionsView = {
  portfolios: [{ id: 7, name: 'طويلة الأجل', archived: false }],
  assets: [{ id: 3, portfolioId: 7, name: 'سهم تجريبي أ', symbol: 'TSTA' }],
  rows: [
    { key: 'a1', kind: 'bonus', id: 1, portfolioId: 7, portfolioName: 'طويلة الأجل', assetId: 3, assetName: 'سهم تجريبي أ', symbol: 'TSTA', state: 'applied', group: 'completed', date: '2026-09-01', terms: '1 سهم مجاني لكل 5', impact: '+20 سهم', cashImpact: null, verification: 'user_verified' },
    { key: 'a2', kind: 'spinoff', id: 2, portfolioId: 7, portfolioName: 'طويلة الأجل', assetId: 3, assetName: 'سهم تجريبي أ', symbol: 'TSTA', state: 'cost_pending', group: 'partial', date: '2026-08-01', terms: '1 من «ب» لكل 2', impact: '+50 «ب» · التكلفة معلّقة', cashImpact: null, verification: 'unverified' },
    { key: 'a3', kind: 'rights', id: 3, portfolioId: 7, portfolioName: 'طويلة الأجل', assetId: 3, assetName: 'سهم تجريبي أ', symbol: 'TSTA', state: 'partially_subscribed', group: 'partial', date: '2026-07-01', terms: '1 لكل 4 بسعر 10 ج.م', impact: 'اكتتاب في 10 سهم', cashImpact: '-101.00', verification: null },
    { key: 'dr5', kind: 'cash_dividend', id: 5, portfolioId: 7, portfolioName: 'طويلة الأجل', assetId: 3, assetName: 'سهم تجريبي أ', symbol: 'TSTA', state: 'paid', group: 'completed', date: '2026-06-01', terms: '1 ج.م للسهم × 120 سهم', impact: 'صافي 108.00 ج.م', cashImpact: '108.00', verification: null },
    { key: 'dr6', kind: 'cash_dividend', id: 6, portfolioId: 7, portfolioName: 'طويلة الأجل', assetId: 3, assetName: 'سهم تجريبي أ', symbol: 'TSTA', state: 'cancelled', group: 'cancelled', date: '2026-05-01', terms: '1 ج.م للسهم × 100 سهم', impact: 'لا أثر (ملغى)', cashImpact: null, verification: null },
  ],
};

function render(empty = false): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(['investments', 'corporate-actions', '', '', '', '', '', ''], empty ? { ...view, rows: [] } : view);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(CorporateActionsPanel)))));
}

describe('corporate actions history', () => {
  it('labels every type and state in words, shows terms, impact and cash impact from the server', () => {
    const html = render();
    for (const text of [
      'أسهم مجانية',
      'انقسام / توزيع عيني',
      'حق اكتتاب (زيادة رأس مال)',
      'توزيع نقدي',
      'مُطبَّق',
      'مُطبَّق — التكلفة معلّقة',
      'اكتتاب جزئي',
      'مدفوع',
      'ملغى',
      '1 سهم مجاني لكل 5',
      '+20 سهم',
      'اكتتاب في 10 سهم',
      '101.00',
      '108.00',
      'لا أثر (ملغى)',
      'تحققت منه من الإفصاح الرسمي',
    ]) {
      expect(html, text).toContain(text);
    }
    // A cash dividend opens the portfolio's dividends tab.
    expect(html).toContain('href="/investments/7?tab=dividends"');
    // Filters: portfolio, stock, type, status, dates.
    for (const label of ['المحفظة', 'السهم', 'النوع', 'الحالة', 'من', 'إلى']) expect(html).toContain(label);
    expect(html).toContain('لا نفترض قواعد البورصة أو الضرائب');
  });

  it('empty history explains what to record', () => {
    expect(render(true)).toContain('لا توجد إجراءات مؤسسية');
  });

  it('numeric table cells keep the RTL alignment; table wrappers are positioned', () => {
    const src = readFileSync(new URL('../src/features/investments/corporate-actions.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/<td className="num (?!\[direction:rtl\])/);
    for (const m of src.matchAll(/className="([^"]*overflow-x-auto[^"]*)"/g)) expect(m[1]).toMatch(/relative/);
  });
});
