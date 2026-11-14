/**
 * A redeemed certificate on screen: «مستردة» is about the principal. Still owed a return → «مستردة — عائد معلّق»;
 * nothing owed → «مستردة بالكامل». A return due after an early redemption is «لا يُصرف — استرداد مبكر» and is left
 * out of the returns to receive. Display only — the figures come from the API. Both languages.
 */
import { registerTranslations, tIn } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CertificateStatusBadge, isUnpaidAfterRedemption, redeemedLabel, returnsToReceive } from '../src/features/certificates/display';

registerTranslations('en', en);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const badge = (c: Parameters<typeof CertificateStatusBadge>[0]['c']) => text(renderToStaticMarkup(createElement(CertificateStatusBadge, { c })));

describe('the redeemed certificate badge', () => {
  it('a return still owed → «مستردة — عائد معلّق» (warning); none → «مستردة بالكامل»', () => {
    expect(badge({ status: 'redeemed', outstandingCount: 1, receivedCount: 2 })).toBe('مستردة — عائد معلّق');
    expect(redeemedLabel({ status: 'redeemed', outstandingCount: 1, receivedCount: 2 }).tone).toBe('warning');
    expect(badge({ status: 'redeemed', outstandingCount: 0, receivedCount: 4 })).toBe('مستردة بالكامل');
    expect(redeemedLabel({ status: 'redeemed', outstandingCount: 0, receivedCount: 4 }).tone).toBe('neutral');
  });

  it('a certificate not redeemed keeps its own status badge', () => {
    expect(badge({ status: 'matured', outstandingCount: 1, receivedCount: 0 })).toBe('مستحقة');
    expect(badge({ status: 'active', outstandingCount: 3, receivedCount: 1 })).toBe('نشطة');
  });

  it('every new label has its English text', () => {
    for (const k of ['مستردة — عائد معلّق', 'مستردة بالكامل', 'لا يُصرف — استرداد مبكر', 'تسجيل استلام استثنائي', 'العوائد المتبقية المستحقة', 'متبقٍ مستحق'])
      expect(tIn('en', k), k).not.toBe(k);
    expect(tIn('en', 'مستردة — عائد معلّق')).toBe('Redeemed — return pending');
    expect(tIn('en', 'مستردة بالكامل')).toBe('Fully redeemed');
  });
});

describe('returns after an early redemption', () => {
  const r = (dueDate: string, status: 'expected' | 'received' = 'expected') => ({ dueDate, status });
  it('only a return not received and due after the redemption date is «not paid»', () => {
    expect(isUnpaidAfterRedemption(r('2026-09-15'), '2026-06-15')).toBe(true);
    expect(isUnpaidAfterRedemption(r('2026-06-15'), '2026-06-15')).toBe(false); // due on it: still owed
    expect(isUnpaidAfterRedemption(r('2026-03-15'), '2026-06-15')).toBe(false); // due before it: still owed
    expect(isUnpaidAfterRedemption(r('2026-09-15', 'received'), '2026-06-15')).toBe(false); // the bank paid it: received
    expect(isUnpaidAfterRedemption(r('2026-09-15'), null)).toBe(false); // not redeemed
  });

  it('the returns to receive leave the unpaid ones out: received + still owed', () => {
    // 4 returns: 2 received, 1 owed, 1 after the early redemption.
    expect(returnsToReceive({ status: 'redeemed', receivedCount: 2, outstandingCount: 1 })).toBe(3);
  });
});
