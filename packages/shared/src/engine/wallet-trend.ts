/**
 * A wallet's balance trend (the mini chart on its card): its end-of-day
 * balance for each day of the last WALLET_TREND_DAYS days, rebuilt from the
 * same source and rules as its current balance — the opening balance plus
 * every movement recorded in the wallet up to that day (computeWalletBalance
 * on the totals with `date <= day`, as the balance "as of" a date already
 * is). Nothing is stored, estimated or filled in:
 *
 * - Transfers are the source wallet's transfer_out and the destination's
 *   transfer_in, each in its own wallet's currency (fees as the movements
 *   record them), so each wallet's trend moves the way its balance did, and
 *   no transfer is income or expense anywhere.
 * - Deleted records are gone from the ledger, and edited ones count with
 *   their current date and amount, exactly as in the current balance.
 * - One wallet = one currency: a trend never mixes currencies or compares
 *   two wallets.
 * - Days before the wallet's opening date have no balance: a wallet opened
 *   during the period has a shorter line and no percentage; one opened today
 *   (or later) has no trend.
 *
 * The change compares the balance at the start of the period (the end of the
 * day before its first day) with the end (today's end of day). The
 * percentage is relative to the size of the starting balance, so its sign is
 * the direction of the change even for a negative balance (−1,000 → −500 is
 * +50%); it is null when it means nothing (a zero start, a shorter history).
 */
import { type IsoDate, addDays } from '../dates';
import { Money, type MoneyInput, type MoneyString } from '../money';
import { type WalletMovementKind, type WalletMovementTotals, computeWalletBalance } from './wallet';

export const WALLET_TREND_DAYS = 30;

export type WalletTrendDirection = 'up' | 'down' | 'flat';

export interface WalletTrendPoint {
  date: IsoDate;
  /** End-of-day balance, in the wallet's currency. */
  balance: MoneyString;
}

export interface WalletTrend {
  walletId: number;
  currency: string;
  days: number;
  /** The day before the period's first day: the starting balance is its end of day. */
  start: IsoDate;
  /** The last day (today in the app's timezone). */
  end: IsoDate;
  /**
   * full: the wallet existed through the whole period; partial: opened during
   * it (the line starts at its opening date, no percentage); unavailable: no
   * history to show (opened today or later).
   */
  coverage: 'full' | 'partial' | 'unavailable';
  points: WalletTrendPoint[];
  startBalance: MoneyString | null;
  endBalance: MoneyString | null;
  /** endBalance − startBalance. */
  change: MoneyString | null;
  direction: WalletTrendDirection | null;
  /** Change ÷ |start| × 100, two decimals; null when not meaningful. */
  percent: string | null;
}

export interface DailyMovementTotal {
  date: IsoDate;
  kind: WalletMovementKind;
  total: MoneyInput;
}

export interface WalletTrendInput {
  walletId: number;
  currency: string;
  openingBalance: MoneyInput;
  openingDate: IsoDate;
  /** The wallet's per-kind totals of every movement up to and including `start`. */
  baseline: WalletMovementTotals;
  /** Its per-day, per-kind totals after `start` up to and including `end` (others are ignored). */
  daily: readonly DailyMovementTotal[];
  end: IsoDate;
  days?: number;
}

/** The period of the trend ending on `end`: `start` is the day before its first day. */
export function walletTrendRange(end: IsoDate, days = WALLET_TREND_DAYS): { start: IsoDate; end: IsoDate } {
  return { start: addDays(end, -days), end };
}

/** Percentage change, relative to the size of the start; null when the start is zero. */
export function balanceChangePercent(start: MoneyInput, end: MoneyInput): string | null {
  const from = Money.of(start);
  if (from.isZero()) return null;
  const ratio = Money.of(end).minus(from).ratioTo(from.abs());
  return ratio === null ? null : ratio.times(100).toFixed(2);
}

const directionOf = (change: Money): WalletTrendDirection => (change.isZero() ? 'flat' : change.isNegative() ? 'down' : 'up');

export function buildWalletTrend(input: WalletTrendInput): WalletTrend {
  const days = input.days ?? WALLET_TREND_DAYS;
  const { start, end } = walletTrendRange(input.end, days);
  const empty: WalletTrend = { walletId: input.walletId, currency: input.currency, days, start, end, coverage: 'unavailable', points: [], startBalance: null, endBalance: null, change: null, direction: null, percent: null };
  // Opened today or later: no day of history to draw.
  if (input.openingDate >= end) return empty;

  const totals = new Map<WalletMovementKind, Money>();
  for (const [kind, v] of Object.entries(input.baseline) as [WalletMovementKind, MoneyInput][]) totals.set(kind, Money.of(v));
  const byDate = new Map<IsoDate, DailyMovementTotal[]>();
  for (const d of input.daily) {
    if (d.date <= start || d.date > end) continue;
    const list = byDate.get(d.date) ?? [];
    list.push(d);
    byDate.set(d.date, list);
  }
  const balanceNow = () => computeWalletBalance(input.openingBalance, Object.fromEntries([...totals].map(([k, v]) => [k, v.toString()]))).balance;

  const partial = input.openingDate > start;
  const points: WalletTrendPoint[] = [];
  if (!partial) points.push({ date: start, balance: balanceNow() });
  for (let day = addDays(start, 1); day <= end; day = addDays(day, 1)) {
    for (const m of byDate.get(day) ?? []) totals.set(m.kind, (totals.get(m.kind) ?? Money.zero()).plus(m.total));
    if (day >= input.openingDate) points.push({ date: day, balance: balanceNow() });
  }
  if (points.length < 2) return empty;

  const first = points[0]!.balance;
  const last = points[points.length - 1]!.balance;
  const change = Money.of(last).minus(first);
  return {
    ...empty,
    coverage: partial ? 'partial' : 'full',
    points,
    startBalance: first,
    endBalance: last,
    change: change.toString(),
    direction: directionOf(change),
    percent: partial ? null : balanceChangePercent(first, last),
  };
}
