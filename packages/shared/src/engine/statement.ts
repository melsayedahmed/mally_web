/**
 * Wallet statement (كشف حساب): the wallet's movements in a date range with a
 * running balance, starting from the balance carried forward into the range.
 *
 *   carried forward = opening balance + Σ signed movements before the range
 *   balance after each entry = previous balance + signed amount
 *   closing balance = carried forward + Σ signed movements in the range
 */
import type { IsoDate } from '../dates';
import { Money, type MoneyInput, type MoneyString } from '../money';
import { WALLET_MOVEMENT_EFFECT, WALLET_MOVEMENT_KINDS, type WalletMovementKind } from './wallet';

export interface StatementMovementInput {
  kind: WalletMovementKind;
  date: IsoDate;
  amount: MoneyInput;
}

export type StatementEntry<T> = Omit<T, 'amount'> & {
  amount: MoneyString;
  /** +amount for inflows, −amount for outflows. */
  signedAmount: MoneyString;
  balanceAfter: MoneyString;
};

export interface WalletStatement<T> {
  openingBalance: MoneyString;
  /** Balance at the start of the range. */
  carriedForward: MoneyString;
  entries: StatementEntry<T>[];
  /** Per-kind totals inside the range. */
  totals: Record<WalletMovementKind, MoneyString>;
  inflow: MoneyString;
  outflow: MoneyString;
  closingBalance: MoneyString;
}

/**
 * `movements` must be every movement of the wallet in chronological order
 * (date, then recording order). Entries outside the range only affect the
 * carried-forward balance.
 */
export function buildWalletStatement<T extends StatementMovementInput>(
  openingBalance: MoneyInput,
  movements: readonly T[],
  range: { start: IsoDate; end: IsoDate },
): WalletStatement<T> {
  // Stable sort by date keeps the caller's tie order (recording order).
  const ordered = [...movements].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let balance = Money.of(openingBalance);
  let carried: Money | null = null;
  const totals = Object.fromEntries(WALLET_MOVEMENT_KINDS.map((k) => [k, Money.zero()])) as Record<WalletMovementKind, Money>;
  let inflow = Money.zero();
  let outflow = Money.zero();
  const entries: StatementEntry<T>[] = [];

  for (const m of ordered) {
    if (m.date > range.end) break;
    if (m.date >= range.start && carried === null) carried = balance;
    const amount = Money.of(m.amount);
    const signed = WALLET_MOVEMENT_EFFECT[m.kind] === 1 ? amount : amount.negated();
    balance = balance.plus(signed);
    if (m.date >= range.start) {
      totals[m.kind] = totals[m.kind].plus(amount);
      if (signed.isNegative()) outflow = outflow.plus(amount);
      else inflow = inflow.plus(amount);
      entries.push({ ...m, amount: amount.toString(), signedAmount: signed.toString(), balanceAfter: balance.toString() });
    }
  }
  const carriedForward = carried ?? balance;

  return {
    openingBalance: Money.of(openingBalance).toString(),
    carriedForward: carriedForward.toString(),
    entries,
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v.toString()])) as Record<WalletMovementKind, MoneyString>,
    inflow: inflow.toString(),
    outflow: outflow.toString(),
    closingBalance: carriedForward.plus(inflow).minus(outflow).toString(),
  };
}
