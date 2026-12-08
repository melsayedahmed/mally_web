/**
 * Wallet balance calculation.
 *
 * A wallet's balance is never stored. It is derived from the opening balance
 * plus every movement recorded against the wallet:
 *
 *   balance = opening
 *           + income              − expenses
 *           + transfers in        − transfers out
 *           − loans given         + loan repayments received
 *           + debts received      − debt repayments
 *           − gold purchases      + gold sales
 *           − certificate purchases + certificate redemptions
 *           − investment funding    + investment returns (linked stock portfolios)
 *           + association payouts (collecting the pot: return of contributions)
 *           − asset payments (the principal paid on an asset bought in installments)
 *           − consolidation adjustments (+ in the reserved opposite case)
 *           + expense refunds (money given back for an expense)
 *
 * Association installments and received certificate returns reach wallets
 * through their linked expense / income transactions, so they are not
 * separate movement kinds (no double counting).
 */
import { FinancialRuleError } from '../errors';
import { Money, type MoneyInput, type MoneyString } from '../money';
import { t } from '../i18n';

export const WALLET_MOVEMENT_KINDS = [
  'income',
  'expense',
  'transfer_in',
  'transfer_out',
  'loan_given',
  'loan_repayment_received',
  'debt_received',
  'debt_repayment',
  'gold_purchase',
  'gold_sale',
  'certificate_purchase',
  'certificate_redemption',
  'association_payout',
  'investment_funding',
  'investment_return',
  'cloud_funding',
  'cloud_return',
  'card_external_payment',
  'asset_payment',
  'consolidation_adjustment_out',
  'consolidation_adjustment_in',
  'expense_refund',
] as const;
export type WalletMovementKind = (typeof WALLET_MOVEMENT_KINDS)[number];

/** +1 increases the wallet, −1 decreases it. Single source of truth for sign rules. */
export const WALLET_MOVEMENT_EFFECT: Readonly<Record<WalletMovementKind, 1 | -1>> = {
  income: 1,
  expense: -1,
  transfer_in: 1,
  transfer_out: -1,
  loan_given: -1,
  loan_repayment_received: 1,
  debt_received: 1,
  debt_repayment: -1,
  gold_purchase: -1,
  gold_sale: 1,
  certificate_purchase: -1,
  certificate_redemption: 1,
  association_payout: 1,
  investment_funding: -1,
  investment_return: 1,
  cloud_funding: -1,
  cloud_return: 1,
  card_external_payment: 1,
  asset_payment: -1,
  consolidation_adjustment_out: -1,
  consolidation_adjustment_in: 1,
  expense_refund: 1,
};

/**
 * How each movement is classified for reporting. Only `income` counts as
 * income and only `expense` counts as expense; everything else moves money
 * between wallets, receivables, liabilities or investments.
 */
export type MovementClass = 'income' | 'expense' | 'transfer' | 'receivable' | 'liability' | 'investment' | 'savings' | 'adjustment';
export const WALLET_MOVEMENT_CLASS: Readonly<Record<WalletMovementKind, MovementClass>> = {
  income: 'income',
  expense: 'expense',
  transfer_in: 'transfer',
  transfer_out: 'transfer',
  loan_given: 'receivable',
  loan_repayment_received: 'receivable',
  debt_received: 'liability',
  debt_repayment: 'liability',
  gold_purchase: 'investment',
  gold_sale: 'investment',
  certificate_purchase: 'investment',
  certificate_redemption: 'investment',
  /** A collection recorded before collections were income (newer ones move the wallet as their income record). */
  association_payout: 'savings',
  /** Capital moved to / from a stock portfolio in linked mode (an asset, never income or expense). */
  investment_funding: 'investment',
  investment_return: 'investment',
  /** Money moved to / from a savings cloud of a linked portfolio (an asset, never income or expense). */
  cloud_funding: 'investment',
  cloud_return: 'investment',
  /** An installment paid from money outside the app: only the card's debt falls (no money wallet moves; never income). */
  card_external_payment: 'liability',
  /** The price paid on an asset in installments: money becomes the asset (never an expense — its maintenance and fees are expenses of their own). */
  asset_payment: 'investment',
  /**
   * Closing a wallet merged into another (P1·S8) when its money was the same money already recorded there: the
   * duplicate leaves the net worth on the merge day. Never income, expense or savings; undone with the merge.
   * `_in` is reserved (a wallet below zero can't be merged).
   */
  consolidation_adjustment_out: 'adjustment',
  consolidation_adjustment_in: 'adjustment',
  /**
   * Money given back for an expense (P1·S10): it gives back spending (in its expense's category, in the month the
   * money came), never income.
   */
  expense_refund: 'expense',
};

export const WALLET_MOVEMENT_LABELS: Readonly<Record<WalletMovementKind, string>> = {
  income: t('دخل'),
  expense: t('مصروف'),
  transfer_in: t('تحويل وارد'),
  transfer_out: t('تحويل صادر'),
  loan_given: t('سلفة ممنوحة'),
  loan_repayment_received: t('سداد سلفة'),
  debt_received: t('دين مستلم'),
  debt_repayment: t('سداد دين'),
  gold_purchase: t('شراء ذهب'),
  gold_sale: t('بيع ذهب'),
  certificate_purchase: t('شراء شهادة'),
  certificate_redemption: t('استرداد شهادة'),
  association_payout: t('استلام جمعية'),
  investment_funding: t('تمويل محفظة استثمار'),
  investment_return: t('عائد من محفظة استثمار'),
  cloud_funding: t('إيداع في سحابة ادخار'),
  cloud_return: t('سحب من سحابة ادخار'),
  card_external_payment: t('سداد قسط بدون محفظة'),
  asset_payment: t('قسط أصل'),
  consolidation_adjustment_out: t('تسوية دمج حسابات'),
  consolidation_adjustment_in: t('تسوية دمج حسابات'),
  expense_refund: t('استرداد مصروف'),
};

export function isCountedAsIncome(kind: WalletMovementKind): boolean {
  return WALLET_MOVEMENT_CLASS[kind] === 'income';
}

export function isCountedAsExpense(kind: WalletMovementKind): boolean {
  return WALLET_MOVEMENT_CLASS[kind] === 'expense';
}

export interface WalletMovement {
  kind: WalletMovementKind;
  amount: MoneyInput;
}

export type WalletMovementTotals = Partial<Record<WalletMovementKind, MoneyInput>>;

export interface WalletBalanceBreakdown {
  openingBalance: MoneyString;
  totals: Record<WalletMovementKind, MoneyString>;
  totalInflow: MoneyString;
  totalOutflow: MoneyString;
  balance: MoneyString;
}

/** Sum raw movements per kind. Movement amounts must be positive magnitudes. */
export function aggregateMovements(movements: Iterable<WalletMovement>): Record<WalletMovementKind, Money> {
  const totals = Object.fromEntries(WALLET_MOVEMENT_KINDS.map((k) => [k, Money.zero()])) as Record<
    WalletMovementKind,
    Money
  >;
  for (const m of movements) {
    const amount = Money.of(m.amount);
    if (amount.isNegative()) {
      throw new RangeError(`Movement amounts are magnitudes and cannot be negative (${m.kind})`);
    }
    totals[m.kind] = totals[m.kind].plus(amount);
  }
  return totals;
}

/** Compute a wallet balance from its opening balance and per-kind movement totals. */
export function computeWalletBalance(
  openingBalance: MoneyInput,
  totals: WalletMovementTotals,
): WalletBalanceBreakdown {
  let inflow = Money.zero();
  let outflow = Money.zero();
  const normalized = {} as Record<WalletMovementKind, MoneyString>;

  for (const kind of WALLET_MOVEMENT_KINDS) {
    const amount = Money.of(totals[kind] ?? '0');
    if (amount.isNegative()) {
      throw new RangeError(`Movement totals are magnitudes and cannot be negative (${kind})`);
    }
    normalized[kind] = amount.toString();
    if (WALLET_MOVEMENT_EFFECT[kind] === 1) inflow = inflow.plus(amount);
    else outflow = outflow.plus(amount);
  }

  const opening = Money.of(openingBalance);
  return {
    openingBalance: opening.toString(),
    totals: normalized,
    totalInflow: inflow.toString(),
    totalOutflow: outflow.toString(),
    balance: opening.plus(inflow).minus(outflow).toString(),
  };
}

/** Convenience: balance straight from a list of movements. */
export function computeWalletBalanceFromMovements(
  openingBalance: MoneyInput,
  movements: Iterable<WalletMovement>,
): WalletBalanceBreakdown {
  return computeWalletBalance(openingBalance, aggregateMovements(movements));
}

/**
 * A wallet can only be archived once it is empty: archived wallets leave every
 * total (dashboard, reports), so archiving one that still holds money — or
 * owes it, for a card — would make that amount silently disappear.
 * Inactive wallets are different: they keep their balance and stay counted
 * wherever all wallets are shown.
 */
export function assertWalletArchivable(balance: MoneyInput): void {
  if (!Money.of(balance).isZero()) {
    throw new FinancialRuleError(
      'INVALID_STATE',
      t('لا يمكن أرشفة محفظة رصيدها {0}؛ حوّل الرصيد إلى محفظة أخرى أولاً حتى يصبح صفراً', [Money.of(balance).toString()]),
      { field: 'status' },
    );
  }
}

/**
 * Total money held across wallets: the sum of every wallet's derived balance.
 * Inactive wallets still hold their money, so they count. Archived wallets
 * are empty by rule (assertWalletArchivable), and a legacy non-zero archived
 * balance is still counted so money never silently disappears.
 */
export function totalWalletsBalance(wallets: Iterable<{ balance: { balance: MoneyInput } }>): MoneyString {
  let total = Money.zero();
  for (const w of wallets) total = total.plus(w.balance.balance);
  return total.toString();
}

/** Balances of the two wallets after a new transfer (preview): source − amount, destination + amount. */
export function balancesAfterTransfer(
  fromBalance: MoneyInput,
  toBalance: MoneyInput,
  amount: MoneyInput,
): { from: MoneyString; to: MoneyString } {
  return { from: Money.of(fromBalance).minus(amount).toString(), to: Money.of(toBalance).plus(amount).toString() };
}

// ---------------------------------------------------------------- display order

export const WALLET_SORT_MODES = ['custom', 'name', 'balance_desc', 'balance_asc'] as const;
export type WalletSortMode = (typeof WALLET_SORT_MODES)[number];

/** The account's wallet order: how the wallets page sorts, and the custom order (wallet ids). */
export interface WalletOrder {
  mode: WalletSortMode;
  ids: number[];
}

/**
 * Wallets for display. `wallets` arrive in the custom order (the API lists
 * them that way); a predefined sort reorders a copy and never changes it.
 * Archived wallets always come last; ties keep the custom order.
 */
export function sortWallets<W extends { name: string; status: string; balance: { balance: MoneyInput } }>(wallets: readonly W[], mode: WalletSortMode): W[] {
  const position = new Map(wallets.map((w, i) => [w, i]));
  const byMode = (a: W, b: W): number => {
    if (mode === 'name') return a.name.localeCompare(b.name, 'ar', { sensitivity: 'base', numeric: true });
    if (mode === 'balance_desc') return Money.of(b.balance.balance).compare(a.balance.balance);
    if (mode === 'balance_asc') return Money.of(a.balance.balance).compare(b.balance.balance);
    return 0;
  };
  return [...wallets].sort(
    (a, b) => Number(a.status === 'archived') - Number(b.status === 'archived') || byMode(a, b) || position.get(a)! - position.get(b)!,
  );
}

/** A new custom order after moving one wallet to `to` (0-based), every other wallet keeping its place. */
export function moveWallet(ids: readonly number[], id: number, to: number): number[] {
  const rest = ids.filter((x) => x !== id);
  const at = Math.max(0, Math.min(to, rest.length));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** Drops wallet `id` just before or just after wallet `target`; the others shift to make room. Unknown ids leave the order as it is. */
export function dropWallet(ids: readonly number[], id: number, target: number, side: 'before' | 'after'): number[] {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return [...ids];
  const rest = ids.filter((x) => x !== id);
  const at = rest.indexOf(target) + (side === 'after' ? 1 : 0);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
