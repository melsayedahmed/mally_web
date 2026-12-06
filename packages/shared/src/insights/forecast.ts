/**
 * Cash-flow forecast: the money in the wallets (not credit cards, the
 * account's currency) day by day over the next 7, 30 and 90 days.
 *
 *   balance(day) = today's balance
 *                + what is scheduled in   (salary, recurring income, certificate returns and maturities, money owed to you…)
 *                − what is scheduled out  (recurring expenses, loan and card payments, association installments,
 *                                          asset installments and maintenance, salary deductions not tied to a recurring rule…)
 *                − variable spending      (the average day of the last 90 days' expenses that no schedule created)
 *
 * Each scheduled item comes from the feature that owns it (the financial
 * calendar's events, the payday plan's deductions, the asset payment plans),
 * once: an expense a schedule created is left out of variable spending, so a
 * payment is never counted twice. Items without a known amount or in another
 * currency are not added — they are counted and stated in the assumptions.
 * Income that is not scheduled is not expected.
 */
import { type IsoDate, addDays, daysBetween } from '../dates';
import { type MoneyString } from '../money';
import { type Dec, ZERO, cv, dec, money } from './stats';

export const FORECAST_HORIZONS = [7, 30, 90] as const;
export type ForecastHorizon = (typeof FORECAST_HORIZONS)[number];
/** How many past days the variable-spending average uses. */
export const FORECAST_HISTORY_DAYS = 90;

export interface ForecastWallet {
  walletId: number;
  name: string;
  balance: MoneyString;
}

export interface ForecastItem {
  date: IsoDate;
  flow: 'in' | 'out';
  amount: MoneyString;
  walletId: number | null;
  /** The calendar source ('salary', 'debt_installment' …) or 'salary_deduction' / 'asset_payment'. */
  source: string;
  name: string;
  /** Its due date passed without it being recorded: counted today. */
  overdue: boolean;
}

export interface ForecastInput {
  today: IsoDate;
  currency: string;
  wallets: ForecastWallet[];
  items: ForecastItem[];
  /** Expenses of the last FORECAST_HISTORY_DAYS days that no schedule created, per day: [date, amount, walletId]. */
  variable: { date: IsoDate; amount: MoneyString; walletId: number }[];
  /** Days of history the account has (from its first record or wallet), at most FORECAST_HISTORY_DAYS. */
  historyDays: number;
  /** Items left out: no amount known yet, or another currency. */
  unknownAmounts: number;
  otherCurrency: number;
  /** A salary schedule is set (its payments are scheduled income). */
  salaryScheduled: boolean;
}

export interface ForecastDay {
  date: IsoDate;
  in: MoneyString;
  out: MoneyString;
  variable: MoneyString;
  balance: MoneyString;
}

export interface ForecastHorizonResult {
  days: ForecastHorizon;
  date: IsoDate;
  balance: MoneyString;
  scheduledIn: MoneyString;
  scheduledOut: MoneyString;
  variableOut: MoneyString;
  /** The lowest balance on the way (and its day). */
  lowest: { date: IsoDate; balance: MoneyString };
  confidence: ForecastConfidence;
}

export interface ForecastConfidence {
  /** 0–100. */
  score: number;
  level: 'high' | 'medium' | 'low';
  factors: { key: 'history' | 'volatility' | 'known_share' | 'unknown_amounts' | 'horizon'; value: string; multiplier: string }[];
}

export type ForecastAssumption =
  | { code: 'variable_spending'; daily: MoneyString; days: number }
  | { code: 'unscheduled_income_excluded' }
  | { code: 'no_salary_schedule' }
  | { code: 'overdue_counted_today'; count: number; amount: MoneyString }
  | { code: 'unknown_amounts'; count: number }
  | { code: 'other_currency'; count: number; currency: string }
  | { code: 'cards_excluded' }
  | { code: 'short_history'; days: number };

export interface CashFlowForecast {
  today: IsoDate;
  currency: string;
  startBalance: MoneyString;
  dailyVariable: MoneyString;
  horizons: ForecastHorizonResult[];
  days: ForecastDay[];
  wallets: { walletId: number; name: string; balance: MoneyString; at: Record<ForecastHorizon, MoneyString> }[];
  /** The first day the total is below zero (null: never within 90 days). */
  shortfall: { date: IsoDate; balance: MoneyString } | null;
  /** Scheduled items over the 90 days, by date. */
  items: ForecastItem[];
  assumptions: ForecastAssumption[];
}

const HORIZON_MULTIPLIER: Record<ForecastHorizon, string> = { 7: '1', 30: '0.9', 90: '0.75' };

/**
 * Confidence of one horizon = 100 × history × volatility × known share × unknown amounts × horizon, where
 * history = min(days of history ÷ 90, 1); volatility = 1 − min(CV of weekly variable spending, 1) ÷ 2;
 * known share = 0.6 + 0.4 × scheduled out ÷ (scheduled + variable out); unknown amounts = 1 − min(5% × count, 30%);
 * horizon = 1 (7 days), 0.9 (30), 0.75 (90). high ≥ 75, medium ≥ 50, otherwise low.
 */
export function forecastConfidence(input: { historyDays: number; weekly: Dec[]; scheduledOut: Dec; variableOut: Dec; unknownAmounts: number; horizon: ForecastHorizon }): ForecastConfidence {
  const history = Math.min(input.historyDays, FORECAST_HISTORY_DAYS);
  const historyM = dec(history).dividedBy(FORECAST_HISTORY_DAYS);
  const spread = cv(input.weekly);
  const volatilityM = spread === null ? dec('0.75') : dec(1).minus(spread.gt(1) ? dec(1) : spread).dividedBy(2).plus('0.5');
  const totalOut = input.scheduledOut.plus(input.variableOut);
  const knownShare = totalOut.gt(0) ? input.scheduledOut.dividedBy(totalOut) : dec(1);
  const knownM = dec('0.6').plus(knownShare.times('0.4'));
  const unknownM = dec(1).minus(dec(Math.min(input.unknownAmounts * 5, 30)).dividedBy(100));
  const horizonM = dec(HORIZON_MULTIPLIER[input.horizon]);
  const value = historyM.times(volatilityM).times(knownM).times(unknownM).times(horizonM).times(100);
  const score = value.toDecimalPlaces(0).toNumber();
  const f = (d: Dec) => d.toDecimalPlaces(4).toFixed(4);
  return {
    score,
    level: score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low',
    factors: [
      { key: 'history', value: String(history), multiplier: f(historyM) },
      { key: 'volatility', value: spread === null ? '' : f(spread), multiplier: f(volatilityM) },
      { key: 'known_share', value: f(knownShare), multiplier: f(knownM) },
      { key: 'unknown_amounts', value: String(input.unknownAmounts), multiplier: f(unknownM) },
      { key: 'horizon', value: String(input.horizon), multiplier: f(horizonM) },
    ],
  };
}

export function forecastCashFlow(input: ForecastInput): CashFlowForecast {
  const { today } = input;
  const horizon = FORECAST_HORIZONS.at(-1)!;
  const end = addDays(today, horizon);
  const start = input.wallets.reduce((s, w) => s.plus(w.balance), ZERO);
  // Variable spending: the average day of the history window (only the days the account existed).
  const historyDays = Math.max(1, Math.min(input.historyDays, FORECAST_HISTORY_DAYS));
  const from = addDays(today, -historyDays);
  const inWindow = input.variable.filter((v) => v.date >= from && v.date < today);
  const variableTotal = inWindow.reduce((s, v) => s.plus(v.amount), ZERO);
  const daily = variableTotal.dividedBy(historyDays);
  // Each wallet's share of variable spending (to spread it over the wallets).
  const share = new Map<number, Dec>();
  for (const v of inWindow) share.set(v.walletId, (share.get(v.walletId) ?? ZERO).plus(v.amount));
  // Weekly totals for the volatility (complete weeks of the window).
  const weekly: Dec[] = [];
  for (let w = 0; w < Math.floor(historyDays / 7); w++) {
    const ws = addDays(today, -(w + 1) * 7);
    const we = addDays(today, -w * 7);
    weekly.push(inWindow.filter((v) => v.date >= ws && v.date < we).reduce((s, v) => s.plus(v.amount), ZERO));
  }

  // Scheduled items: overdue ones count today; nothing after the horizon.
  const items = input.items
    .map((i) => (i.date < today ? { ...i, date: today, overdue: true } : i))
    .filter((i) => i.date <= end)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.flow === b.flow ? 0 : a.flow === 'in' ? -1 : 1));
  const overdue = items.filter((i) => i.overdue);

  const days: ForecastDay[] = [];
  const walletBal = new Map(input.wallets.map((w) => [w.walletId, dec(w.balance)]));
  const walletAt = new Map<number, Partial<Record<ForecastHorizon, MoneyString>>>();
  const known = new Set(input.wallets.map((w) => w.walletId));
  let balance = start;
  let shortfall: CashFlowForecast['shortfall'] = null;
  const totals = { in: ZERO, out: ZERO, variable: ZERO };
  const results: ForecastHorizonResult[] = [];
  let lowest = { date: today, balance: start };
  // Day 0 is today: what is due today (and overdue) moves today's balance; variable spending starts tomorrow.
  for (let n = 0; n <= horizon; n++) {
    const date = addDays(today, n);
    const todays = items.filter((i) => i.date === date);
    const inflow = todays.filter((i) => i.flow === 'in').reduce((s, i) => s.plus(i.amount), ZERO);
    const outflow = todays.filter((i) => i.flow === 'out').reduce((s, i) => s.plus(i.amount), ZERO);
    const variable = n === 0 ? ZERO : daily;
    balance = balance.plus(inflow).minus(outflow).minus(variable);
    totals.in = totals.in.plus(inflow);
    totals.out = totals.out.plus(outflow);
    totals.variable = totals.variable.plus(variable);
    for (const i of todays) if (i.walletId !== null && known.has(i.walletId)) walletBal.set(i.walletId, walletBal.get(i.walletId)!.plus(i.flow === 'in' ? i.amount : dec(i.amount).negated()));
    if (variable.gt(0) && variableTotal.gt(0)) {
      for (const [id, s] of share) if (known.has(id)) walletBal.set(id, walletBal.get(id)!.minus(variable.times(s).dividedBy(variableTotal)));
    }
    days.push({ date, in: money(inflow), out: money(outflow), variable: money(variable), balance: money(balance) });
    if (balance.lt(lowest.balance)) lowest = { date, balance };
    if (!shortfall && balance.lt(0)) shortfall = { date, balance: money(balance) };
    const h = FORECAST_HORIZONS.find((x) => x === n);
    if (h) {
      for (const [id, b] of walletBal) walletAt.set(id, { ...walletAt.get(id), [h]: money(b) });
      results.push({
        days: h,
        date,
        balance: money(balance),
        scheduledIn: money(totals.in),
        scheduledOut: money(totals.out),
        variableOut: money(totals.variable),
        lowest: { date: lowest.date, balance: money(lowest.balance) },
        confidence: forecastConfidence({ historyDays: input.historyDays, weekly, scheduledOut: totals.out, variableOut: totals.variable, unknownAmounts: input.unknownAmounts, horizon: h }),
      });
    }
  }

  const assumptions: ForecastAssumption[] = [
    { code: 'variable_spending', daily: money(daily), days: historyDays },
    { code: 'unscheduled_income_excluded' },
    { code: 'cards_excluded' },
  ];
  if (!input.salaryScheduled) assumptions.push({ code: 'no_salary_schedule' });
  if (overdue.length) assumptions.push({ code: 'overdue_counted_today', count: overdue.length, amount: money(overdue.reduce((s, i) => s.plus(i.flow === 'out' ? dec(i.amount) : dec(i.amount).negated()), ZERO)) });
  if (input.unknownAmounts) assumptions.push({ code: 'unknown_amounts', count: input.unknownAmounts });
  if (input.otherCurrency) assumptions.push({ code: 'other_currency', count: input.otherCurrency, currency: input.currency });
  if (input.historyDays < FORECAST_HISTORY_DAYS) assumptions.push({ code: 'short_history', days: input.historyDays });

  return {
    today,
    currency: input.currency,
    startBalance: money(start),
    dailyVariable: money(daily),
    horizons: results,
    days,
    wallets: input.wallets.map((w) => ({ walletId: w.walletId, name: w.name, balance: w.balance, at: walletAt.get(w.walletId) as Record<ForecastHorizon, MoneyString> })),
    shortfall,
    items,
    assumptions,
  };
}

/** Days from today to a date (negative: past). */
export const daysUntil = (today: IsoDate, date: IsoDate) => daysBetween(today, date);
