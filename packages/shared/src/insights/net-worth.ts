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
import type { CalendarEvent, CalendarSource } from '../calendar';
import { type IsoDate, addDays, daysBetween, daysInMonth, formatIsoDate, parseIsoDate } from '../dates';
import { type MoneyString } from '../money';
import type { SettlementListItem } from '../types/entities';
import { type Dec, ZERO, changePercent, dec, money } from './stats';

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
 * «صافي السيولة»: the money in the wallets after what is owed — every credit-card installment left (billed or not) and
 * the debts, or, with `owed`, only what of them falls due in the period (liquidityDuesTotals) — plus whatever the user
 * ticks, the money still coming in the period (`expected`, the ticked expectedIncome) and less the money going out in it
 * (`outgoing`: the ticked expectedOutgoing and the daily spending expected, liquidityDailySpending):
 *   wallets + card credit − (card debt + debts) [+ loans + gold + silver + stocks + certificates + clouds + (assets − their installments left)] [+ expected] [− outgoing]
 * With nothing ticked, nothing expected or going out and no `owed` it is the view's own `liquidity`; with every extra,
 * its `netWorth` (the same parts, so the pages never disagree).
 */
export function liquidityOf(
  b: NetWorthBreakdown,
  extras: Iterable<LiquidityExtra>,
  expected: MoneyString = '0.00',
  owed?: { cards: MoneyString; debts: MoneyString },
  outgoing: MoneyString = '0.00',
): MoneyString {
  let result = dec(b.wallets)
    .plus(b.cardCredit)
    .minus(owed ? owed.cards : b.cardDebt)
    .minus(owed ? owed.debts : b.debts)
    .plus(expected)
    .minus(outgoing);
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

/** The calendar's events that take money out besides what is owed: a recurring expense and an association's
 * installment, still expected (not recorded or skipped), with an amount, dated in the period. */
const OUT_SOURCES: ReadonlySet<CalendarSource> = new Set(['recurring_expense', 'association_payment']);
const stillGoingOut = (e: CalendarEvent, range: { from: IsoDate; to: IsoDate }) =>
  OUT_SOURCES.has(e.source) && e.status !== 'done' && e.status !== 'skipped' && e.amount !== null && dec(e.amount).gt(0) && e.date >= range.from && e.date <= range.to;

/**
 * The money «صافي السيولة» counts as going out in the period besides what is owed: the calendar's recurring expenses
 * (bills, subscriptions…) and association installments dated in it, not recorded or skipped yet — a late one too — in
 * `currency`. Oldest first. Each has its own box (their ticked total, with the daily spending, is liquidityOf's
 * `outgoing`). What a recurring rule creates is never in the daily spending (the forecast's own rule): never twice.
 */
export function expectedOutgoing(events: readonly CalendarEvent[], range: { from: IsoDate; to: IsoDate }, currency: string): CalendarEvent[] {
  return events
    .filter((e) => stillGoingOut(e, range) && e.currency === currency)
    .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** How many of the period's outgoing events are in another currency (not counted). */
export function expectedOutgoingElsewhere(events: readonly CalendarEvent[], range: { from: IsoDate; to: IsoDate }, currency: string): number {
  return events.filter((e) => stillGoingOut(e, range) && e.currency !== currency).length;
}

/**
 * The everyday spending expected in the rest of the period: the cash-flow forecast's average day (`daily`: the last 90
 * days' expenses no schedule created) for each day after today up to the period's end — today's own spending is
 * already in the balances, as in the forecast.
 */
export function liquidityDailySpending(daily: MoneyString, today: IsoDate, range: { from: IsoDate; to: IsoDate }): { days: number; total: MoneyString } {
  const days = Math.max(0, daysBetween(today, range.to));
  return { days, total: money(dec(daily).times(days)) };
}

/** The key of the daily spending's own box (unticked: left out). */
export const LIQUIDITY_DAILY_KEY = 'daily-spending';

/** One dated movement of the period's way: + money coming, − money owed or going out; null or a past date: today. */
export interface LiquidityMove {
  date: IsoDate | null;
  amount: MoneyString;
}

export interface LiquidityTimeline {
  /** The balance at the end of the period (the page's result). */
  end: MoneyString;
  /** The lowest end-of-day balance from today to the end, and its first day. */
  lowest: { date: IsoDate; balance: MoneyString };
  /** The first day it is below zero (null: never). */
  belowZero: IsoDate | null;
  /** Each month of the period: the balance on its last day and its lowest day (from today). */
  months: { end: IsoDate; balance: MoneyString; lowest: { date: IsoDate; balance: MoneyString } }[];
}

/**
 * «صافي السيولة» day by day, from today to the period's end — the way the cash-flow forecast walks: `start` (the wallets,
 * card credit and the ticked extras), each ticked movement on its day (a late or undated one today), and the daily
 * spending (`daily`, 0 when unticked) every day after today. Its end is the page's result; the lowest day says whether
 * the money runs out before the money coming arrives.
 */
export function liquidityTimeline(start: MoneyString, moves: readonly LiquidityMove[], daily: MoneyString, today: IsoDate, range: { from: IsoDate; to: IsoDate }): LiquidityTimeline {
  const byDay = new Map<IsoDate, Dec>();
  for (const m of moves) {
    const day = m.date === null || m.date < today ? today : m.date;
    if (day > range.to) continue;
    byDay.set(day, (byDay.get(day) ?? ZERO).plus(m.amount));
  }
  const perDay = dec(daily);
  let balance = dec(start);
  let lowest: { date: IsoDate; balance: Dec } | null = null;
  let belowZero: IsoDate | null = null;
  const months: LiquidityTimeline['months'] = [];
  let month: { date: IsoDate; balance: Dec } | null = null;
  const total = Math.max(0, daysBetween(today, range.to));
  for (let n = 0; n <= total; n++) {
    const day = addDays(today, n);
    balance = balance.plus(byDay.get(day) ?? ZERO).minus(n === 0 ? ZERO : perDay);
    if (!lowest || balance.lt(lowest.balance)) lowest = { date: day, balance };
    if (!belowZero && balance.lt(0)) belowZero = day;
    if (!month || balance.lt(month.balance)) month = { date: day, balance };
    const { year, month: m, day: d } = parseIsoDate(day);
    if (d === daysInMonth(year, m) || n === total) {
      months.push({ end: day, balance: money(balance), lowest: { date: month.date, balance: money(month.balance) } });
      month = null;
    }
  }
  // Day 0 always runs (today is in the period), so there is a lowest day.
  return { end: money(balance), lowest: { date: lowest!.date, balance: money(lowest!.balance) }, belowZero, months };
}

/** The total of the expected income events, without the ones the user unticked (`skipped`: their keys). */
export function expectedIncomeTotal(events: readonly CalendarEvent[], skipped: ReadonlySet<string>): MoneyString {
  return money(events.reduce((s, e) => (skipped.has(e.key) ? s : s.plus(e.amount ?? 0)), ZERO));
}

/** What a payment owed in the period is: a credit card's, an installment loan's installment, a plain debt. */
export type LiquidityDueKind = 'card' | 'installment' | 'debt';

/** One payment «صافي السيولة» takes off in the period (`key`: the calendar's, or `debt:<id>` for a plain debt). */
export interface LiquidityDue {
  key: string;
  kind: LiquidityDueKind;
  name: string;
  /** Its due date (null: a plain debt with none). */
  date: IsoDate | null;
  /** What is left of it. */
  amount: MoneyString;
  /** Its date passed and it is not paid. */
  overdue: boolean;
  /** A card's charges not on a statement yet (they fall due at the next one). */
  unbilled: boolean;
}

/** The calendar's payments taken from what is owed: a card's (its statement with the installments billed on it, and
 * what isn't billed yet) and an installment loan's. A plain debt's due date is read from the debt itself. */
const DUE_SOURCES: Partial<Record<CalendarSource, LiquidityDueKind>> = { card_payment: 'card', debt_installment: 'installment' };

const stillDue = (e: CalendarEvent, to: IsoDate) =>
  DUE_SOURCES[e.source] !== undefined && e.status !== 'done' && e.status !== 'skipped' && e.amount !== null && dec(e.amount).gt(0) && e.date <= to;

const byDate = (a: LiquidityDue, b: LiquidityDue) =>
  a.date !== b.date ? ((a.date ?? '') < (b.date ?? '') ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

/**
 * What «صافي السيولة» takes off in the period: only what falls due by its end, unpaid — a late one too.
 * - `dues`: each card payment and loan installment of the calendar (`events`: the period's and the overdue ones before
 *   it, overdueBefore) in `currency`, and each open plain debt due by then (from the debts list, so one late for long
 *   still counts). Oldest first. Each is counted unless unticked.
 * - `undated`: the open plain debts with no due date — listed apart, counted too (owed now) unless unticked.
 * - `elsewhere`: how many of the calendar's payments are in another currency (not counted: the page is in one).
 * Everything due after the period is left out.
 */
export function liquidityDues(
  events: readonly CalendarEvent[],
  debts: readonly SettlementListItem[],
  range: { from: IsoDate; to: IsoDate },
  currency: string,
  today: IsoDate,
): { dues: LiquidityDue[]; undated: LiquidityDue[]; elsewhere: number } {
  const seen = new Set<string>();
  const dues: LiquidityDue[] = [];
  let elsewhere = 0;
  for (const e of events) {
    if (seen.has(e.key) || !stillDue(e, range.to)) continue;
    seen.add(e.key);
    if (e.currency !== currency) elsewhere++;
    else dues.push({ key: e.key, kind: DUE_SOURCES[e.source]!, name: e.name, date: e.date, amount: money(dec(e.amount!)), overdue: e.date < today, unbilled: /^card_payment:\d+u:/.test(e.key) });
  }
  const undated: LiquidityDue[] = [];
  for (const d of debts) {
    if (d.debtType === 'installment' || d.status !== 'open' || !dec(d.remaining).gt(0)) continue;
    const due: LiquidityDue = { key: `debt:${d.id}`, kind: 'debt', name: d.personName, date: d.dueDate, amount: money(dec(d.remaining)), overdue: d.dueDate !== null && d.dueDate < today, unbilled: false };
    if (d.dueDate === null) undated.push(due);
    else if (d.dueDate <= range.to) dues.push(due);
  }
  return { dues: dues.sort(byDate), undated: undated.sort(byDate), elsewhere };
}

/** What is taken off: the dues and the undated debts not unticked (`skipped`: their keys) — the cards apart. */
export function liquidityDuesTotals(dues: readonly LiquidityDue[], undated: readonly LiquidityDue[], skipped: ReadonlySet<string>): { cards: MoneyString; debts: MoneyString } {
  let cards = ZERO;
  let debts = ZERO;
  for (const d of dues) {
    if (skipped.has(d.key)) continue;
    if (d.kind === 'card') cards = cards.plus(d.amount);
    else debts = debts.plus(d.amount);
  }
  for (const d of undated) if (!skipped.has(d.key)) debts = debts.plus(d.amount);
  return { cards: money(cards), debts: money(debts) };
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
