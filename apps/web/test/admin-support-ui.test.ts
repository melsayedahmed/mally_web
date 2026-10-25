/** User management & support in the browser: records, diagnostics and the audit, in Arabic and English, without amounts. */
import { type SupportAuditEntry, type SupportIssue, type SupportSectionPage, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { SupportPanel } from '../src/features/admin/support';

const USER = 7;
const WALLETS: SupportSectionPage = {
  section: 'wallets',
  total: 2,
  page: 1,
  pageSize: 25,
  records: [
    {
      id: 11,
      entity: 'wallet',
      kind: 'كاش',
      title: 'محفظة سارة',
      status: { label: 'نشط', tone: 'success' },
      fields: [
        { label: 'تاريخ الرصيد الافتتاحي', value: '2026-01-01', kind: 'date' },
        { label: 'حركات مسجلة', value: 4, kind: 'count' },
        { label: 'الرصيد صفر', value: false, kind: 'flag' },
        { label: 'بطاقة ائتمان مرتبطة', value: null, kind: 'text' },
      ],
      actions: ['wallet.rename', 'wallet.archive', 'wallet.delete'],
    },
    {
      id: 12,
      entity: 'wallet',
      kind: 'بطاقة',
      title: 'محفظة البطاقة',
      status: { label: 'مؤرشف', tone: 'neutral' },
      fields: [{ label: 'أُنشئت', value: '2026-03-04T10:00:00.000Z', kind: 'date' }],
      actions: [],
    },
  ],
};
const ISSUES: SupportIssue[] = [
  {
    code: 'card_wallet_status',
    severity: 'warning',
    title: 'حالة محفظة البطاقة لا تطابق حالة البطاقة',
    detail: 'قد تظهر البطاقة في مكان ولا تظهر في آخر، أو تُرفض عمليات عليها. الإصلاح يعيد ضبط حالة المحفظة كما تحددها البطاقة، دون تغيير أي عملية.',
    record: { type: 'credit_card', id: 3, title: 'بطاقة سارة' },
    action: 'card.sync_wallet',
  },
  {
    code: 'recurring_failing',
    severity: 'info',
    title: 'معاملة متكررة انتهى آخر تشغيل لها بخطأ',
    detail: 'مرات الفشل المسجلة: 2. السبب يظهر لصاحب الحساب في صفحة المعاملات المتكررة.',
    record: { type: 'recurring', id: 9, title: 'إيجار' },
    action: null,
  },
];
const AUDIT: SupportAuditEntry[] = [
  { id: 2, admin: { id: 1, email: 'admin@example.com' }, targetUserId: USER, targetEmail: 'sara@example.com', entityType: 'credit_card', entityId: 3, action: 'card.delete', reason: 'طلب دعم 4521', outcome: 'succeeded', errorCode: null, summary: {}, requestId: 'req-9', createdAt: '2026-10-25T10:00:00Z' },
  { id: 1, admin: { id: 1, email: 'admin@example.com' }, targetUserId: USER, targetEmail: 'sara@example.com', entityType: 'credit_card', entityId: 3, action: 'card.delete', reason: 'طلب دعم 4521', outcome: 'failed', errorCode: 'INVALID_PASSWORD', summary: {}, requestId: 'req-8', createdAt: '2026-10-25T09:59:00Z' },
];

function render() {
  const qc = new QueryClient();
  qc.setQueryData(['admin', 'support', USER, 'section', 'wallets', 1], WALLETS);
  qc.setQueryData(['admin', 'support', USER, 'diagnostics'], ISSUES);
  qc.setQueryData(['admin', 'support', USER, 'audit'], AUDIT);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(SupportPanel, { userId: USER })))));
}
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('the support panel', () => {
  it('Arabic: sections, records with their facts and actions, diagnostics with the safe action, the audit with outcomes', () => {
    const html = render();
    for (const x of ['المحافظ', 'بطاقات الائتمان', 'الاشتراك والإحالات', 'محفظة سارة', 'حركات مسجلة', 'إعادة تسمية المحفظة', 'أرشفة المحفظة', 'حذف المحفظة', 'إصلاح حالة محفظة البطاقة', 'نُفّذ', 'لم يُنفَّذ', 'INVALID_PASSWORD', 'طلب دعم 4521']) {
      expect(html, x).toContain(x);
    }
    // The flag reads yes/no; an empty link reads —; a card's wallet has no actions of its own.
    expect(html).toMatch(/الرصيد صفر<\/dt><dd[^>]*>لا</);
    expect(html.match(/data-support-record="12"[\s\S]*?<\/li>/)![0]).not.toContain('<button');
    // Diagnostics: a fix is offered only where one exists.
    expect(html.match(/إصلاح حالة محفظة البطاقة/g)).toHaveLength(1);
  });

  it('English: every fixed text translated; only the user’s own names and the reason stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render();
    for (const x of ['User data', 'Wallets', 'Diagnostics', 'Rename wallet', 'Archive wallet', 'Delete wallet', 'Recorded movements', 'Balance is zero', 'Repair the card&#x27;s wallet status', 'Support actions log', 'Done', 'Not done', 'Recorded failures: 2.']) {
      expect(html, x).toContain(x);
    }
    const visible = html.replace(/<[^>]+>/g, ' ').replace(/محفظة سارة|محفظة البطاقة|بطاقة سارة|إيجار|طلب دعم 4521/g, '');
    expect(visible).not.toMatch(/[؀-ۿ]/);
  });
});
