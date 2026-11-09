/**
 * Filtered transaction lists and success messages: the count and the page range, the results
 * total (all pages, one figure per currency), the wallet statement's visible in / out / net, and
 * messages built from the saved record only after the save succeeded. Illustrative data only.
 */
import { registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { z } from 'zod';
import { en } from '@pfm/shared/i18n/en';
import { type FormEvent, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResultsSummary, pageRange } from '../src/features/transactions/ResultsSummary';
import { transferDeletedMessage, transferSavedMessage, txDeletedMessage, txSavedMessage } from '../src/features/transactions/messages';
import { visibleTotals } from '../src/features/wallets/WalletStatement';
import { useEntityForm } from '../src/features/settings/useEntityForm';
import { bindPrivacyAccount, setAmountsHidden } from '../src/lib/privacy';

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock('../src/components/ui/Toast', async (original) => ({ ...((await original()) as object), useToast: () => toast }));

const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
const plain = (s: string) => s.replace(/<[^>]+>/g, '').replace(/[‎‏؜]/g, '').replace(/\s+/g, ' ');
beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(() => lang('ar'));

describe('count and page range', () => {
  it('a single page has no range; later pages show the rows they hold', () => {
    expect(pageRange(12, 1, 15, 12)).toBeNull();
    expect(pageRange(42, 1, 15, 15)).toEqual({ from: 1, to: 15 });
    expect(pageRange(42, 2, 15, 15)).toEqual({ from: 16, to: 30 });
    expect(pageRange(42, 3, 15, 12)).toEqual({ from: 31, to: 42 });
    expect(pageRange(42, 4, 15, 0)).toBeNull();
  });

  it('the bar: matching count, this page’s rows, and the all-pages total per currency (never summed across)', () => {
    const html = plain(
      renderToStaticMarkup(
        createElement(ResultsSummary, {
          scope: 'نوفمبر 2026',
          count: 'عدد',
          total: 1250,
          page: 2,
          pageSize: 15,
          shown: 15,
          totals: [
            { currency: 'EGP', amount: '15750.00' },
            { currency: 'USD', amount: '200.00' },
          ],
        }),
      ),
    );
    expect(html).toContain('المعروض 16–30 في هذه الصفحة');
    expect(html).toContain('إجمالي النتائج (كل الصفحات):');
    expect(html).toContain('15,750.00');
    expect(html).toContain('200.00');
    expect(html).not.toContain('15,950');
  });

  it('one page: just the results total', () => {
    const html = plain(renderToStaticMarkup(createElement(ResultsSummary, { count: '12 عملية', total: 12, page: 1, pageSize: 15, shown: 12, totals: [{ currency: 'EGP', amount: '15750.00' }] })));
    expect(html).toContain('12 عملية');
    expect(html).toContain('إجمالي النتائج:');
    expect(html).not.toContain('المعروض');
  });

  it('English labels', () => {
    registerTranslations('en', en);
    lang('en');
    const html = plain(renderToStaticMarkup(createElement(ResultsSummary, { count: '42', total: 42, page: 3, pageSize: 15, shown: 12, totals: [{ currency: 'EGP', amount: '15750.00' }] })));
    expect(html).toContain('showing 31–42 on this page');
    expect(html).toContain('Filtered total (all pages):');
    expect(html).toContain('15,750.00');
  });
});

describe('wallet statement: the visible movements’ total', () => {
  it('money in and out are kept apart, with their net', () => {
    expect(visibleTotals([{ signedAmount: '5000.00' }, { signedAmount: '-350.00' }, { signedAmount: '-1200.50' }])).toEqual({ inflow: '5000.00', outflow: '1550.50', net: '3449.50' });
    expect(visibleTotals([{ signedAmount: '-350.00' }])).toEqual({ inflow: '0.00', outflow: '350.00', net: '-350.00' });
    expect(visibleTotals([])).toEqual({ inflow: '0.00', outflow: '0.00', net: '0.00' });
  });
});

describe('success messages', () => {
  it('Arabic: the record type and its saved amount', () => {
    lang('ar');
    expect(plain(txSavedMessage('expense', 'created', { amount: '350.00', currency: 'EGP' }))).toBe('تم تسجيل مصروف 350.00 ج.م');
    expect(plain(txSavedMessage('income', 'created', { amount: '5000.00', currency: 'EGP' }))).toBe('تم تسجيل دخل 5,000.00 ج.م');
    expect(plain(txSavedMessage('expense', 'updated', { amount: '350.00', currency: 'EGP' }))).toBe('تم تحديث المصروف بقيمة 350.00 ج.م');
    expect(plain(txDeletedMessage('income', { amount: '5000.00', currency: 'EGP' }))).toBe('تم حذف دخل بقيمة 5,000.00 ج.م');
    expect(plain(transferSavedMessage('created', { amount: '1000.00', fromCurrency: 'EGP', fromWalletName: 'البنك', toWalletName: 'الكاش' }))).toBe('تم تحويل 1,000.00 ج.م من «البنك» إلى «الكاش»');
    expect(plain(transferDeletedMessage({ amount: '1000.00', fromCurrency: 'EGP', fromWalletName: 'البنك', toWalletName: 'الكاش' }))).toBe('تم حذف تحويل بقيمة 1,000.00 ج.م وإرجاع الأرصدة');
  });

  it('the record’s own currency, and English', () => {
    registerTranslations('en', en);
    lang('en');
    expect(plain(txSavedMessage('expense', 'created', { amount: '350.00', currency: 'EGP' }))).toBe('Expense of EGP 350.00 recorded successfully.');
    expect(plain(txSavedMessage('income', 'created', { amount: '5000.00', currency: 'USD' }))).toBe('Income of USD 5,000.00 recorded successfully.');
    expect(plain(txSavedMessage('income', 'updated', { amount: '5000.00', currency: 'EGP' }))).toBe('Income updated: EGP 5,000.00.');
  });

  it('privacy mode: the amount stays hidden, as everywhere on screen', () => {
    bindPrivacyAccount(1);
    setAmountsHidden(true);
    expect(txSavedMessage('expense', 'created', { amount: '350.00', currency: 'EGP' })).not.toContain('350');
    setAmountsHidden(false);
  });
});

describe('the save flow', () => {
  /** Runs the form's submit once, capturing it from a render. */
  async function submitWith(save: () => Promise<unknown>) {
    let submit: ReturnType<typeof useEntityForm<{ amount: string }>>['submit'] | null = null;
    function Probe() {
      submit = useEntityForm({ amount: '350' }).submit;
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    const done = vi.fn();
    await submit!(z.object({ amount: z.string() }), save, (saved) => txSavedMessage('expense', 'created', saved as { amount: string; currency: string }), done)({ preventDefault: () => undefined } as FormEvent);
    return done;
  }

  it('the message uses the server-confirmed record, after the save', async () => {
    lang('ar');
    const done = await submitWith(async () => ({ id: 1, amount: '360.00', currency: 'EGP' }));
    expect(toast.success).toHaveBeenCalledOnce();
    expect(plain(toast.success.mock.calls[0]![0] as string)).toBe('تم تسجيل مصروف 360.00 ج.م');
    expect(done).toHaveBeenCalledOnce();
  });

  it('a failed save shows no success message', async () => {
    const done = await submitWith(async () => {
      throw new Error('network');
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
  });
});
