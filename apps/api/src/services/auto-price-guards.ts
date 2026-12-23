/**
 * Prices that arrive automatically (0145) are not typed: a listed stock or index the sources read takes no typed price
 * from its first automatic day on, and an automatic price is neither edited nor removed. Days before that stay open,
 * and so does everything once its automatic prices stop (AUTO_COVERAGE_DAYS without one).
 */
import { type AutoPriceInfo, FinancialRuleError, t } from '@pfm/shared';

/** The message for a typed price on a day that has automatic prices (also a bulk row's issue). */
export const autoStockMessage = (info: AutoPriceInfo) => t('من {0} سعر هذا السهم يُسجَّل تلقائياً ({1})؛ لا حاجة لإدخاله', [info.since, info.source]);
export const autoIndexMessage = (info: AutoPriceInfo) => t('من {0} قيم هذا المؤشر تُسجَّل تلقائياً ({1})؛ لا حاجة لإدخالها', [info.since, info.source]);

/** Whether a typed price of `date` is refused: the stock or index is priced automatically from an earlier or the same day. */
export const autoCovers = (info: AutoPriceInfo | null | undefined, date: string): info is AutoPriceInfo => !!info && date >= info.since;

export function assertTypedStockPrice(info: AutoPriceInfo | null | undefined, date: string, field = 'priceDate'): void {
  if (autoCovers(info, date)) throw new FinancialRuleError('INVALID_STATE', autoStockMessage(info), { field });
}

export function assertTypedIndexValue(info: AutoPriceInfo | null | undefined, date: string, field = 'date'): void {
  if (autoCovers(info, date)) throw new FinancialRuleError('INVALID_STATE', autoIndexMessage(info), { field });
}

/** An automatic price stays as it arrived. */
export function assertNotAutomatic(entryMethod: string): void {
  if (entryMethod === 'auto') throw new FinancialRuleError('INVALID_STATE', t('هذا السعر وصل تلقائياً؛ لا يُعدَّل ولا يُحذف'));
}
