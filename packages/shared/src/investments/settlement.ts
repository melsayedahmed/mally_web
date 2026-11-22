/**
 * Cash settlement (T+N): a sale's proceeds reach your "available" cash N business days after the trade, as a broker
 * shows it. This only splits the portfolio's cash for display — the cash total, every balance and every figure stay
 * exactly as recorded. EGX business days are Sunday to Thursday; official holidays are not known to the app, so a
 * sale around a holiday may show as available a day or two before the broker does.
 */
import { Money, type MoneyString } from '../money';
import type { IsoDate } from '../dates';
import type { InvestmentTransaction } from './schemas';

export const SETTLEMENT_DAYS_OPTIONS = [0, 1, 2, 3] as const;
export const DEFAULT_SETTLEMENT_DAYS = 2;

const dayOfWeek = (d: IsoDate) => new Date(`${d}T00:00:00Z`).getUTCDay();
const plusDays = (d: IsoDate, n: number): IsoDate => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10) as IsoDate;
/** Friday (5) and Saturday (6) are the EGX weekend. */
export const isEgxBusinessDay = (d: IsoDate) => dayOfWeek(d) !== 5 && dayOfWeek(d) !== 6;

/** The date a trade settles: `days` EGX business days after the trade date (T+0 = the trade date itself). */
export function settlementDate(tradeDate: IsoDate, days: number): IsoDate {
  let d = tradeDate;
  for (let left = days; left > 0; ) {
    d = plusDays(d, 1);
    if (isEgxBusinessDay(d)) left--;
  }
  return d;
}

export interface PendingSettlement {
  transactionId: number;
  assetId: number | null;
  tradeDate: IsoDate;
  settlesOn: IsoDate;
  amount: MoneyString;
}

export interface CashSettlement {
  days: number;
  cash: MoneyString;
  /** Cash you can use now: cash − sale proceeds still settling. */
  available: MoneyString;
  /** Sale proceeds not settled yet (part of cash). */
  pending: MoneyString;
  items: PendingSettlement[];
}

/**
 * Split cash into available and still settling: every live sale (and rights sale) whose settlement date is after
 * today. Purchases take cash on the trade date, as brokers reserve it at once.
 */
export function cashSettlement(transactions: readonly Pick<InvestmentTransaction, 'id' | 'type' | 'assetId' | 'tradeDate' | 'netAmount' | 'reversedAt'>[], cash: MoneyString, days: number, today: IsoDate): CashSettlement {
  const items: PendingSettlement[] = [];
  if (days > 0) {
    for (const t of transactions) {
      if (t.reversedAt || (t.type !== 'sell' && t.type !== 'rights_sale')) continue;
      const settlesOn = settlementDate(t.tradeDate, days);
      if (settlesOn > today) items.push({ transactionId: t.id, assetId: t.assetId, tradeDate: t.tradeDate, settlesOn, amount: Money.of(t.netAmount).toString() });
    }
  }
  items.sort((a, b) => (a.settlesOn < b.settlesOn ? -1 : a.settlesOn > b.settlesOn ? 1 : a.transactionId - b.transactionId));
  const pending = Money.sum(items.map((i) => i.amount));
  return { days, cash: Money.of(cash).toString(), available: Money.of(cash).minus(pending).toString(), pending: pending.toString(), items };
}
