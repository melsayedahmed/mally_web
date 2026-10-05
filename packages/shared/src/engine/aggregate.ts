import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';

/** Group items by key and sum their amounts exactly. Preserves first-seen key order. */
export function sumBy<T, K>(
  items: Iterable<T>,
  key: (item: T) => K,
  amount: (item: T) => MoneyInput,
): Map<K, Money> {
  const totals = new Map<K, Money>();
  for (const item of items) {
    const k = key(item);
    totals.set(k, (totals.get(k) ?? Money.zero()).plus(amount(item)));
  }
  return totals;
}

export interface CountedAmountInput {
  id: number;
  name: string;
  amount: MoneyInput;
  count: number;
}

export interface CountedBreakdownLine {
  id: number;
  name: string;
  amount: MoneyString;
  count: number;
  /** Share of the total, 2 dp. Null when the total is zero. */
  sharePercent: string | null;
}

/**
 * Lines sorted by amount (largest first, then id) with each line's share of
 * the total. Zero-amount lines are dropped unless `keep` says otherwise.
 */
export function breakdownLines<T extends CountedAmountInput>(
  items: Iterable<T>,
  keep: (item: T) => boolean = () => false,
): (Omit<T, 'amount'> & CountedBreakdownLine)[] {
  const list = [...items].filter((i) => !Money.of(i.amount).isZero() || keep(i));
  const total = Money.sum(list.map((i) => i.amount));
  return list
    .map((i) => ({ ...i, amount: Money.of(i.amount) }))
    .sort((a, b) => b.amount.compare(a.amount) || a.id - b.id)
    .map((i) => ({ ...i, amount: i.amount.toString(), sharePercent: toPercentString(i.amount.ratioTo(total)) }));
}

/** Sum the `amount` field of a list of records. */
export function sumAmounts(items: Iterable<{ amount: MoneyInput }>): Money {
  let total = Money.zero();
  for (const item of items) total = total.plus(item.amount);
  return total;
}
