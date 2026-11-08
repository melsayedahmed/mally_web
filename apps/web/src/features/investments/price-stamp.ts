import type { InvestmentPriceRecord } from '@pfm/shared';
import { formatShortDate } from '../../lib/format';

/** A recorded price's date, with its reading time when it has one ("HH:MM", application timezone). */
export function priceStamp(p: Pick<InvestmentPriceRecord, 'priceDate' | 'priceTime'>): string {
  return p.priceTime ? `${formatShortDate(p.priceDate)} ⁨${p.priceTime}⁩` : formatShortDate(p.priceDate);
}
