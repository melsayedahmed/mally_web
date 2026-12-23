/**
 * Net worth: today's position from the monthly report (its own definition —
 * every asset and liability counted once), its parts, and its history from
 * the daily snapshots (migration 0129, net_worth_snapshots) — one per day the
 * account was valued, never a value carried back to a day before snapshots began.
 *
 *   net worth = total assets − total liabilities
 *   total assets      = wallets (not credit cards) + card credit + loans owed to you + investments + assets
 *   investments       = gold + silver + certificates + stock portfolios + savings clouds
 *   total liabilities = debts + credit-card debt + asset installments left
 *
 * Liquidity (wallets + card credit − card debt − debts) is shown apart from
 * the assets: an asset is not cash.
 */
import type { CalendarEvent } from '../calendar';
import { type IsoDate, addDays, daysInMonth, formatIsoDate, parseIsoDate } from '../dates';
import { type MoneyString } from '../money';
import { ZERO, changePercent, dec, money } from './stats';

export type NetWorthComponentKey =
  | 'wallets'
  | 'cardCredit'
  | 'loans'
  | 'gold'
  | 'silver'
  | 'certificates'
  | 'stocks'
  | 'clouds'
  | 'assets'
  | 'debts'
  | 'cardDebt'
  | 'assetInstallments';

export const NET_WORTH_ASSET_KEYS = ['wallets', 'cardCredit', 'loans', 'gold', 'silver', 'certificates', 'stocks', 'clouds', 'assets'] as const satisfies readonly NetWorthComponentKey[];
export const NET_WORTH_LIABILITY_KEYS = ['debts', 'cardDebt', 'assetInstallments'] as const satisfies readonly NetWorthComponentKey[];

export type NetWorthBreakdown = Record<NetWorthComponentKey, MoneyString>;

export interface NetWorthSnapshot {
  day: IsoDate;
  totalAssets: MoneyString;
  totalLiabilities: MoneyString;
  netWorth: MoneyString;
  liquidity: MoneyString;
}

export interface NetWorthChange {
  days: number;
  /** The snapshot it is measured from (the latest on or before that many days ago); null: none that old. */
  from: IsoDate | null;
  amount: MoneyString | null;
  percent: string | null;
}

export interface NetWorthView {
  asOf: IsoDate;
  currency: string;
  totalAssets: MoneyString;
  totalLiabilities: MoneyString;
  netWorth: MoneyString;
  liquidity: MoneyString;
  breakdown: NetWorthBreakdown;
  /** Share of total assets per asset part (2 dp). */
  allocation: { key: NetWorthComponentKey; value: MoneyString; percent: string | null }[];
  /** Assets & properties by category (the user's share). */
  assetsByCategory: { category: string; count: number; value: MoneyString }[];
  /** Data limits that affect today's value. */
  caveats: { unpricedHoldings: number; staleHoldings: number; unvaluedPortfolios: number; unvaluedGoldPieces: number; excludedAssets: number };
  /** Oldest first (one point per snapshot day; long ranges keep the last day of each month and the last 31 days). */
  history: NetWorthSnapshot[];
  /** The first day with a snapshot (history starts there). */
  since: IsoDate | null;
  changes: NetWorthChange[];
}

/** What «صافي السيولة» can add on request, in the order the page lists them. */
export const LIQUIDITY_EXTRAS = ['loans', 'gold', 'silver', 'stocks', 'certificates', 'clouds', 'assets'] as const;
export type LiquidityExtra = (typeof LIQUIDITY_EXTRAS)[number];

/** What one extra adds: its value — the assets net of what is still owed on their price (never one without the other). */
export function liquidityExtraValue(b: NetWorthBreakdown, extra: LiquidityExtra): MoneyString {
  return extra === 'assets' ? money(dec(b.assets).minus(b.assetInstallments)) : b[extra];
}

/**
 * «صافي السيولة»: the money in the wallets after everything owed now — every credit-card installment left (billed or
 * not) and the debts — plus whatever the user ticks, and the money still coming in the period (`expected`, the ticked
 * expectedIncome):
 *   wallets + card credit − (card debt + debts) [+ loans + gold + silver + stocks + certificates + clouds + (assets − their installments left)] [+ expected]
 * With nothing ticked and nothing expected it is the view's own `liquidity`; with every extra and nothing expected, its
 * `netWorth` (the same parts, so the pages never disagree).
 */
export function liquidityOf(b: NetWorthBreakdown, extras: Iterable<LiquidityExtra>, expected: MoneyString = '0.00'): MoneyString {
  let result = dec(b.wallets).plus(b.cardCredit).minus(b.cardDebt).minus(b.debts).plus(expected);
  for (const extra of new Set(extras)) result = result.plus(liquidityExtraValue(b, extra));
  return money(result);
}

/** «صافي السيولة»'s period, in months (the toggle at its top): this month, two months or three. */
export const LIQUIDITY_PERIODS = [1, 2, 3] as const;
export type LiquidityPeriod = (typeof LIQUIDITY_PERIODS)[number];

/** The period's days: from the 1st of `today`'s month to the last day of its last month (1: this month's last day). */
export function liquidityPeriodRange(today: IsoDate, months: LiquidityPeriod): { from: IsoDate; to: IsoDate } {
  const { year, month } = parseIsoDate(today);
  const last = month - 1 + months - 1;
  const y = year + (last - (last % 12)) / 12;
  const m = (last % 12) + 1;
  return { from: formatIsoDate({ year, month, day: 1 }), to: formatIsoDate({ year: y, month: m, day: daysInMonth(y, m) }) };
}

/** The calendar's events that bring money in, still expected: not recorded (done) or skipped, with an amount. */
const stillExpected = (e: CalendarEvent, range: { from: IsoDate; to: IsoDate }) =>
  e.flow === 'income' && e.status !== 'done' && e.status !== 'skipped' && e.amount !== null && dec(e.amount).gt(0) && e.date >= range.from && e.date <= range.to;

/**
 * The money «صافي السيولة» counts as coming in the period, which the wallets don't hold yet: the calendar's income
 * events dated in it (the salary on payday, recurring income, an association's collection, certificate returns,
 * freelance payments) not recorded or skipped yet — a late one too — in `currency` (the account's, as every figure of
 * the page). Oldest first. Each has its own box; the total of the ticked ones is liquidityOf's `expected`.
 */
export function expectedIncome(events: readonly CalendarEvent[], range: { from: IsoDate; to: IsoDate }, currency: string): CalendarEvent[] {
  return events
    .filter((e) => stillExpected(e, range) && e.currency === currency)
    .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** How many still-expected income events of the period are in another currency (not counted: the page is in one). */
export function expectedIncomeElsewhere(events: readonly CalendarEvent[], range: { from: IsoDate; to: IsoDate }, currency: string): number {
  return events.filter((e) => stillExpected(e, range) && e.currency !== currency).length;
}

/** The total of the expected income events, without the ones the user unticked (`skipped`: their keys). */
export function expectedIncomeTotal(events: readonly CalendarEvent[], skipped: ReadonlySet<string>): MoneyString {
  return money(events.reduce((s, e) => (skipped.has(e.key) ? s : s.plus(e.amount ?? 0)), ZERO));
}

/** The parts must add up: Σ asset parts = total assets, Σ liability parts = total liabilities. */
export function checkBreakdown(b: NetWorthBreakdown, totalAssets: MoneyString, totalLiabilities: MoneyString): boolean {
  const a = NET_WORTH_ASSET_KEYS.reduce((s, k) => s.plus(b[k]), ZERO);
  const l = NET_WORTH_LIABILITY_KEYS.reduce((s, k) => s.plus(b[k]), ZERO);
  return a.equals(dec(totalAssets)) && l.equals(dec(totalLiabilities));
}

export function allocationOf(b: NetWorthBreakdown, totalAssets: MoneyString): NetWorthView['allocation'] {
  const total = dec(totalAssets);
  return NET_WORTH_ASSET_KEYS.map((key) => ({ key, value: b[key], percent: total.gt(0) ? dec(b[key]).dividedBy(total).times(100).toDecimalPlaces(2).toFixed(2) : null }));
}

/** Thin a long daily history: every day of the last 31 days, and the last snapshot of each earlier month. */
export function thinHistory(points: readonly NetWorthSnapshot[], today: IsoDate): NetWorthSnapshot[] {
  const recentFrom = addDays(today, -30);
  const out: NetWorthSnapshot[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const next = points[i + 1];
    if (p.day >= recentFrom || !next || next.day.slice(0, 7) !== p.day.slice(0, 7)) out.push(p);
  }
  return out;
}

export function netWorthChanges(points: readonly NetWorthSnapshot[], current: MoneyString, today: IsoDate, spans: readonly number[] = [30, 90, 365]): NetWorthChange[] {
  return spans.map((days) => {
    const at = addDays(today, -days);
    const base = [...points].reverse().find((p) => p.day <= at) ?? null;
    if (!base) return { days, from: null, amount: null, percent: null };
    return { days, from: base.day, amount: money(dec(current).minus(base.netWorth)), percent: changePercent(current, base.netWorth) };
  });
}
