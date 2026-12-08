/**
 * Refunds of an expense in the web app (P1·S11, static markup): what came back and what is left, «تسجيل استرداد»
 * offered only while something is left and the expense can take one, the reason when it can't, and English.
 * Illustrative data only.
 */
import { type ExpenseRefunds, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { RefundsCard } from '../src/features/refunds/ExpenseRefunds';

const DATA: ExpenseRefunds = {
  expenseId: 7,
  expenseAmount: '1000.00',
  refunded: '400.00',
  remaining: '600.00',
  notRefundable: null,
  refunds: [{ id: 1, expenseId: 7, walletId: 2, walletName: 'خزنة البيت', currency: 'EGP', date: '2026-04-05', amount: '400.00', instrumentId: null, instrumentName: null, notes: null, createdAt: '2026-04-05T10:00:00Z' }],
};
const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const text = (data: ExpenseRefunds) => plain(renderToStaticMarkup(createElement(RefundsCard, { data, currency: 'EGP', onAdd: () => undefined, onRemove: () => undefined })));
const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
afterEach(() => lang('ar'));

describe('an expense’s refunds', () => {
  it('what came back and what is left; a new one only while something is left', () => {
    const t = text(DATA);
    expect(t).toContain('الاستردادات');
    expect(t).toContain('المسترد:');
    expect(t).toContain('المتبقي:');
    expect(t).toContain('خزنة البيت');
    expect(t).toContain('تسجيل استرداد');
    expect(text({ ...DATA, remaining: '0.00' })).not.toContain('تسجيل استرداد');
  });

  it('an expense that can’t take one says why; one without refunds explains what a refund does', () => {
    const card = text({ ...DATA, refunds: [], notRefundable: 'مشتريات البطاقة الائتمانية تُصحَّح من صفحة البطاقة (رصيد دائن على الكشف)، وليس باسترداد' });
    expect(card).toContain('صفحة البطاقة');
    expect(card).not.toContain('تسجيل استرداد');
    expect(text({ ...DATA, refunds: [], refunded: '0.00', remaining: '1000.00' })).toContain('ومش بتتحسب دخل');
  });

  it('in English', () => {
    registerTranslations('en', en);
    lang('en');
    const t = text({ ...DATA, refunds: [], refunded: '0.00', remaining: '1000.00' });
    expect(t).toContain('Refunds');
    expect(t).toContain('Record a refund');
    expect(t).toContain('never counted as income');
  });
});
