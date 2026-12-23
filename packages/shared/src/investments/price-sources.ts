/**
 * The automatic price sources in the admin (0147): for each feed (exchange rates, gold, silver, the world price, EGX
 * prices, indices, the Arabic stock names, six months of history) its sources in the order they are tried, the last
 * time each was tried, whether it worked and why not. The first source that answers is used; the others are backups,
 * tried only when the ones before them fail — or by the admin's «جرّب كل المصادر» check.
 */
import { t as tl } from '../i18n';

export const PRICE_FEEDS = ['gold', 'silver', 'world', 'stocks', 'indices', 'stock_names', 'stock_history', 'fx'] as const;
export type PriceFeed = (typeof PRICE_FEEDS)[number];

export interface PriceSourceStatus {
  source: string;
  url: string;
  /** 1 = the main source; 2, 3… the backups in the order they are tried. */
  order: number;
  /** The last attempt (null: never tried yet). */
  triedAt: string | null;
  ok: boolean | null;
  /** The source's own error text (English, as the fetch saw it); priceSourceReason shows it in words. */
  error: string | null;
  /** The last attempt was the admin's check, not an automatic fetch. */
  byCheck: boolean;
  lastOkAt: string | null;
  lastFailedAt: string | null;
  failuresInRow: number;
}

export interface PriceFeedStatus {
  feed: PriceFeed;
  /** The source of the prices kept now (null: none kept yet). */
  inUse: string | null;
  /** When those prices were fetched. */
  updatedAt: string | null;
  /** Stocks done of all listed (the Arabic names, the history). */
  progress: { done: number; total: number } | null;
  sources: PriceSourceStatus[];
}

export interface PriceSourcesOverview {
  feeds: PriceFeedStatus[];
}

export function priceFeedLabel(feed: PriceFeed): string {
  switch (feed) {
    case 'gold':
      return tl('الدهب');
    case 'silver':
      return tl('الفضة');
    case 'world':
      return tl('السعر العالمي للدهب والفضة');
    case 'stocks':
      return tl('أسعار الأسهم');
    case 'indices':
      return tl('المؤشرات');
    case 'stock_names':
      return tl('قايمة الأسهم بالعربي');
    case 'stock_history':
      return tl('أسعار آخر 6 شهور');
    case 'fx':
      return tl('أسعار الصرف');
  }
}

/** When the feed is fetched and what it is for. */
export function priceFeedNote(feed: PriceFeed): string {
  switch (feed) {
    case 'gold':
    case 'silver':
      return tl('كل 6 ساعات: 3 و9 الصبح و3 و9 بالليل بتوقيت القاهرة.');
    case 'world':
      return tl('مع كل تحديث للدهب والفضة: بنراجع بيه الأسعار المحلية، وبيبقى الاحتياطي لو كل المواقع المصرية وقعت.');
    case 'stocks':
      return tl('كل ربع ساعة في الجلسة وبعد الإغلاق، من الأحد للخميس. متأخرة حوالي 15 دقيقة.');
    case 'indices':
      return tl('مع أسعار الأسهم من نفس المصدر.');
    case 'stock_names':
      return tl('مرة في اليوم مع أول تحديث للأسهم: أسماء الأسهم بالعربي.');
    case 'stock_history':
      return tl('مرة واحدة لكل سهم، وبتكمل مع كل تحديث للأسهم.');
    case 'fx':
      return tl('مرتين في اليوم: 9 الصبح و9 بالليل بتوقيت القاهرة.');
  }
}

/** Why a source failed, in words (the source's own error text stays visible next to it). */
export function priceSourceReason(error: string | null | undefined): string {
  if (!error) return '';
  const http = /^HTTP (\d{3})/.exec(error);
  if (http) {
    const code = http[1]!;
    if (code === '404') return tl('الصفحة مش موجودة عندهم ({0})', [code]);
    if (code === '429') return tl('طلبات كتير: الموقع وقّفنا مؤقتاً ({0})', [code]);
    if (code === '401' || code === '403') return tl('الموقع رافض طلباتنا ({0})', [code]);
    if (code.startsWith('5')) return tl('الموقع عنده مشكلة ({0})', [code]);
    return tl('الموقع رد بخطأ ({0})', [code]);
  }
  if (/timeout|timed out|aborted/i.test(error)) return tl('الموقع ما ردش في الوقت المحدد');
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|getaddrinfo|certificate|socket/i.test(error)) return tl('مش قادرين نوصل للموقع');
  if (/unexpected (answer|page)|Unexpected token|JSON|no page could be read/i.test(error)) return tl('شكل الصفحة اتغير: مش قادرين نقرا الأسعار منها');
  if (/too far/i.test(error)) return tl('الأسعار اللي رجعت بعيدة بزيادة عن المتوقع فاترفضت');
  if (/priced above|^bad \d+|^no \d+$/.test(error)) return tl('أسعار العيارات مش منطقية فاترفضت');
  const currency = /^no ([A-Z]{3})$/.exec(error);
  if (currency) return tl('العملة {0} ناقصة في الرد', [currency[1]!]);
  if (/^no (prices|stock listed|history|Arabic names)|^only \d+/i.test(error)) return tl('ما رجعش أسعار كفاية');
  return tl('فشل');
}
