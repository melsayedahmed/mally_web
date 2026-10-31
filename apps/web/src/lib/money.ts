/**
 * The web's amount formatter: the shared formatMoney (EGP, ar-EG digits,
 * 2 decimals), masked while privacy mode is on. Display only — never used
 * for values that are submitted or calculated.
 */
import { formatMoney as formatShared, type MoneyInput } from '@pfm/shared';
import { amountsHidden, maskedAmount } from './privacy';

export function formatMoney(amount: MoneyInput, options: Parameters<typeof formatShared>[1] = {}): string {
  return amountsHidden() ? maskedAmount(options.withCurrency ?? true, options.currency) : formatShared(amount, options);
}
