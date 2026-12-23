import { describe, expect, it } from 'vitest';
import { PRICE_FEEDS, priceFeedLabel, priceFeedNote, priceSourceReason } from '../src';

describe('price sources in the admin', () => {
  it('every error a fetch records reads as a reason in words', () => {
    const cases: [string, string][] = [
      ['HTTP 403', 'الموقع رافض طلباتنا (403)'],
      ['HTTP 401', 'الموقع رافض طلباتنا (401)'],
      ['HTTP 404', 'الصفحة مش موجودة عندهم (404)'],
      ['HTTP 429', 'طلبات كتير: الموقع وقّفنا مؤقتاً (429)'],
      ['HTTP 503', 'الموقع عنده مشكلة (503)'],
      ['HTTP 418', 'الموقع رد بخطأ (418)'],
      ['The operation was aborted due to timeout', 'الموقع ما ردش في الوقت المحدد'],
      ['fetch failed', 'مش قادرين نوصل للموقع'],
      ['getaddrinfo ENOTFOUND example.com', 'مش قادرين نوصل للموقع'],
      ['unexpected answer', 'شكل الصفحة اتغير: مش قادرين نقرا الأسعار منها'],
      ['unexpected page', 'شكل الصفحة اتغير: مش قادرين نقرا الأسعار منها'],
      ['Unexpected token < in JSON at position 0', 'شكل الصفحة اتغير: مش قادرين نقرا الأسعار منها'],
      ['no page could be read', 'شكل الصفحة اتغير: مش قادرين نقرا الأسعار منها'],
      ['EGP 99 is too far from 50', 'الأسعار اللي رجعت بعيدة بزيادة عن المتوقع فاترفضت'],
      ['24: 9000 is too far from the world price 6000.00', 'الأسعار اللي رجعت بعيدة بزيادة عن المتوقع فاترفضت'],
      ['21 is priced above 24', 'أسعار العيارات مش منطقية فاترفضت'],
      ['bad 21', 'أسعار العيارات مش منطقية فاترفضت'],
      ['no 18', 'أسعار العيارات مش منطقية فاترفضت'],
      ['no EGP', 'العملة EGP ناقصة في الرد'],
      ['no prices', 'ما رجعش أسعار كفاية'],
      ['only 12 stocks listed', 'ما رجعش أسعار كفاية'],
      ['only 2 of 4 indices', 'ما رجعش أسعار كفاية'],
      ['no Arabic names', 'ما رجعش أسعار كفاية'],
      ['no history', 'ما رجعش أسعار كفاية'],
      ['something new', 'فشل'],
    ];
    for (const [error, reason] of cases) expect(priceSourceReason(error), error).toBe(reason);
    expect(priceSourceReason(null)).toBe('');
  });

  it('every feed has a name and a note', () => {
    for (const feed of PRICE_FEEDS) {
      expect(priceFeedLabel(feed).length, feed).toBeGreaterThan(2);
      expect(priceFeedNote(feed).length, feed).toBeGreaterThan(10);
    }
  });
});
