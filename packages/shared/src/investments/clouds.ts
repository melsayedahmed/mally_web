/**
 * Savings clouds: named balances inside an investment portfolio that grow at
 * an annual return the user sets (an assumption — never a provider's rate).
 *
 * Rate model
 * - The configured percentage is an annual effective rate (APY).
 *   dailyRate = (1 + APY / 100)^(1 / 365) − 1, so 365 days of daily
 *   compounding give exactly the APY (leap years have 366 accrual days).
 * - Fractional powers use decimal.js (60 significant digits); nothing is
 *   computed in floating point. Balances are carried unrounded through the
 *   replay and rounded half-up to piasters only when reported.
 *
 * Day convention (replayCloud)
 * - A day's transactions apply first; the day's accrual is then earned on
 *   that day's closing balance at the rate in effect on that day. Money
 *   deposited on day D earns from D; money withdrawn on day D earns nothing
 *   from D on. Only completed days accrue (up to the day before `asOf`), so
 *   one deposit P on day 0 is worth P × (1 + r)^d on day d.
 * - Each day accrues once (the replay walks each date once): no duplicates.
 * - Rates have effective dates; a new rate applies from its date onward and
 *   never changes the days before it.
 *
 * Return modes
 * - simulated: the app accrues the estimated return into the balance. It is
 *   a projection of the user's assumption, labelled as such — not money
 *   received and not an investment gain.
 * - recorded: no simulation enters the balance; the user records the return
 *   actually credited ("return" transactions, at most one per day). The
 *   estimates are still shown, as projections only.
 */
import { z } from 'zod';
import { type IsoDate, addDays, daysBetween, daysInMonth, parseIsoDate } from '../dates';
import { type DecimalValue, FinanceDecimal, Money, type MoneyString } from '../money';
import { isoDate, optionalEntityId, optionalIsoDate, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import { t as tl } from '../i18n';

// ---------------------------------------------------------------- constants

export const CLOUD_ICONS = ['cloud', 'piggy', 'home', 'car', 'plane', 'graduation', 'heart', 'gift', 'shield', 'star'] as const;
export type CloudIcon = (typeof CLOUD_ICONS)[number];
export const CLOUD_DISPLAY_MODES = ['daily', 'monthly'] as const;
export type CloudDisplayMode = (typeof CLOUD_DISPLAY_MODES)[number];
export const CLOUD_DISPLAY_MODE_LABELS: Readonly<Record<CloudDisplayMode, string>> = { daily: tl('يومي / مرن'), monthly: tl('شهري') };
export const CLOUD_RETURN_MODES = ['simulated', 'recorded'] as const;
export type CloudReturnMode = (typeof CLOUD_RETURN_MODES)[number];
export const CLOUD_RETURN_MODE_LABELS: Readonly<Record<CloudReturnMode, string>> = {
  simulated: tl('عائد تقديري يحسبه التطبيق'),
  recorded: tl('أسجّل العائد الفعلي بنفسي'),
};
export const CLOUD_TX_TYPES = ['deposit', 'withdrawal', 'return'] as const;
export type CloudTxType = (typeof CLOUD_TX_TYPES)[number];
export const CLOUD_TX_LABELS: Readonly<Record<CloudTxType, string>> = { deposit: tl('إيداع'), withdrawal: tl('سحب'), return: tl('عائد مستلم فعلياً') };
/** Upper bound of the configured APY (a typo guard, not a market assumption). */
export const CLOUD_MAX_APY = '100';

// ---------------------------------------------------------------- rate math

const D = (v: DecimalValue) => new FinanceDecimal(v);
const money = (v: FinanceDecimal) => Money.of(v.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2)).toString();

/** Effective daily rate of an APY in percent: (1 + APY/100)^(1/365) − 1 (unrounded decimal string). */
export function dailyRateFromApy(apy: string): string {
  return dailyRate(apy).toString();
}
function dailyRate(apy: string): FinanceDecimal {
  const a = D(apy);
  if (a.isZero()) return D(0);
  return a.div(100).plus(1).pow(D(1).div(365)).minus(1);
}

/** principal × (1 + dailyRate)^days (no cash flows), unrounded. */
export function compoundBalance(principal: string, apy: string, days: number): FinanceDecimal {
  return D(principal).times(dailyRate(apy).plus(1).pow(days));
}

export interface CloudProjection {
  apy: string;
  /** Effective daily rate in percent (e.g. "0.0261"), 8 decimals. */
  dailyRatePercent: string;
  /** Estimated profit of one more day on the balance. */
  daily: MoneyString;
  /** Over 30 days, compounding daily (no cash flows). */
  thirtyDay: MoneyString;
  /** Over the calendar month of `asOf` (its actual number of days). */
  month: MoneyString;
  monthDays: number;
  /** Balance at the end of the month of `asOf` (today and the remaining days of the month accrue). */
  endOfMonthBalance: MoneyString;
  daysLeftInMonth: number;
  /** Over 365 days. */
  year: MoneyString;
}

/** Estimates for a balance at an APY, as of a date (no cash flows assumed). */
export function cloudProjection(balance: string, apy: string, asOf: IsoDate): CloudProjection {
  const b = D(balance);
  const r = dailyRate(apy);
  const grow = (days: number) => b.times(r.plus(1).pow(days));
  const { year, month, day } = parseIsoDate(asOf);
  const monthDays = daysInMonth(year, month);
  const daysLeft = monthDays - day + 1;
  return {
    apy: D(apy).toFixed(2),
    dailyRatePercent: r.times(100).toDecimalPlaces(8, FinanceDecimal.ROUND_HALF_UP).toFixed(8),
    daily: money(b.times(r)),
    thirtyDay: money(grow(30).minus(b)),
    month: money(grow(monthDays).minus(b)),
    monthDays,
    endOfMonthBalance: money(grow(daysLeft)),
    daysLeftInMonth: daysLeft,
    year: money(grow(365).minus(b)),
  };
}

// ---------------------------------------------------------------- replay

export interface CloudRate {
  effectiveFrom: IsoDate;
  /** Percent, e.g. "18.0000". */
  apy: string;
}

export interface CloudTxLike {
  id: number;
  type: CloudTxType;
  date: IsoDate;
  amount: string;
  reversedAt?: string | null;
}

export interface CloudPoint {
  date: IsoDate;
  balance: MoneyString;
  /** Deposits − withdrawals up to the date. */
  contributed: MoneyString;
}

export interface CloudViolation {
  transactionId: number;
  date: IsoDate;
  /** The balance just before the withdrawal (rounded). */
  available: MoneyString;
}

export interface CloudReplay {
  /** Balance at `asOf` (after its transactions; today's accrual not yet earned). */
  balance: MoneyString;
  /** Sum of deposits. */
  deposited: MoneyString;
  withdrawn: MoneyString;
  /** Deposits − withdrawals. */
  netContributions: MoneyString;
  /** simulated mode: estimated return accrued so far (projection, not money received); recorded mode: 0. */
  simulatedAccrued: MoneyString;
  /** Returns the user recorded as actually credited. */
  recordedReturns: MoneyString;
  /** Accrual days walked (each date once). */
  accrualDays: number;
  /** The rate in effect on `asOf`. */
  currentApy: string;
  violations: CloudViolation[];
  /** Closing balance per day, thinned to at most `maxPoints`. */
  series: CloudPoint[];
}

const ORDER: Record<CloudTxType, number> = { deposit: 0, return: 1, withdrawal: 2 };

function rateOn(rates: readonly CloudRate[], date: IsoDate): CloudRate | null {
  let found: CloudRate | null = null;
  for (const r of rates) if (r.effectiveFrom <= date) found = r;
  return found;
}

/**
 * Replay a cloud's live transactions and rate history up to `asOf`
 * (see the day convention above). A withdrawal larger than the balance of
 * its day is reported as a violation (and the balance floors at zero).
 */
export function replayCloud(input: { transactions: readonly CloudTxLike[]; rates: readonly CloudRate[]; mode: CloudReturnMode; asOf: IsoDate; maxPoints?: number }): CloudReplay {
  const rates = [...input.rates].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const txs = input.transactions.filter((t) => !t.reversedAt && t.date <= input.asOf).sort((a, b) => a.date.localeCompare(b.date) || ORDER[a.type] - ORDER[b.type] || a.id - b.id);
  const byDate = new Map<IsoDate, CloudTxLike[]>();
  for (const t of txs) byDate.set(t.date, [...(byDate.get(t.date) ?? []), t]);

  let balance = D(0);
  let deposited = D(0);
  let withdrawn = D(0);
  let accrued = D(0);
  let recorded = D(0);
  let days = 0;
  const violations: CloudViolation[] = [];
  const points: CloudPoint[] = [];
  const dailyByApy = new Map<string, FinanceDecimal>();
  const rateFor = (apy: string) => dailyByApy.get(apy) ?? (dailyByApy.set(apy, dailyRate(apy)), dailyByApy.get(apy)!);

  const first = txs[0]?.date;
  if (first) {
    for (let date = first; date <= input.asOf; date = addDays(date, 1)) {
      for (const t of byDate.get(date) ?? []) {
        const amount = D(t.amount);
        if (t.type === 'deposit') {
          balance = balance.plus(amount);
          deposited = deposited.plus(amount);
        } else if (t.type === 'return') {
          balance = balance.plus(amount);
          recorded = recorded.plus(amount);
        } else {
          const available = balance.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP);
          if (amount.gt(available)) violations.push({ transactionId: t.id, date, available: money(balance) });
          balance = FinanceDecimal.max(balance.minus(amount), 0);
          withdrawn = withdrawn.plus(amount);
        }
      }
      if (date === input.asOf) {
        points.push({ date, balance: money(balance), contributed: money(deposited.minus(withdrawn)) });
        break;
      }
      // A completed day: earn on its closing balance at the day's rate.
      if (input.mode === 'simulated') {
        const rate = rateOn(rates, date);
        if (rate && balance.gt(0)) {
          const earned = balance.times(rateFor(rate.apy));
          balance = balance.plus(earned);
          accrued = accrued.plus(earned);
        }
      }
      days++;
      points.push({ date, balance: money(balance), contributed: money(deposited.minus(withdrawn)) });
    }
  }

  const max = input.maxPoints ?? 120;
  const step = Math.max(1, Math.ceil(points.length / max));
  const series = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  return {
    balance: money(balance),
    deposited: money(deposited),
    withdrawn: money(withdrawn),
    netContributions: money(deposited.minus(withdrawn)),
    simulatedAccrued: money(accrued),
    recordedReturns: money(recorded),
    accrualDays: days,
    currentApy: rateOn(rates, input.asOf)?.apy ?? rates.at(-1)?.apy ?? '0',
    violations,
    series,
  };
}

/** Days from `from` to `to` (inclusive of from, exclusive of to) — the accrual days of an amount held over that span. */
export const accrualDaysBetween = (from: IsoDate, to: IsoDate) => Math.max(0, daysBetween(from, to));

// ---------------------------------------------------------------- validation

/** APY in percent: 0 to 100, up to 4 decimals. */
export const cloudApy = z
  .union([z.string(), z.number()], { error: tl('النسبة السنوية رقم بين 0 و100') })
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && D(v).gte(0) && D(v).lte(CLOUD_MAX_APY), { error: tl('النسبة السنوية رقم بين 0 و100 بحد أقصى 4 منازل عشرية') })
  .transform((v) => D(v).toFixed(4));

const optionalMoney = z
  .union([positiveMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));
const requestId = z.uuid({ error: tl('قيمة غير صالحة') }).optional();

const cloudSettings = {
  name: requiredText(60),
  description: optionalText(300),
  icon: z.enum(CLOUD_ICONS, { error: tl('اختر أيقونة من القائمة') }).default('cloud'),
  displayMode: z.enum(CLOUD_DISPLAY_MODES, { error: tl('اختر طريقة العرض') }).default('daily'),
  returnMode: z.enum(CLOUD_RETURN_MODES, { error: tl('اختر طريقة حساب العائد') }).default('simulated'),
  /** Optional savings goal. */
  goalAmount: optionalMoney,
  /** Monthly mode: optional monthly target and planned withdrawal date. */
  monthlyTarget: optionalMoney,
  plannedWithdrawalDate: optionalIsoDate,
};

export const cloudCreateSchema = z.object({
  portfolioId: z.coerce.number({ error: tl('اختر المحفظة') }).int().positive({ error: tl('اختر المحفظة') }),
  ...cloudSettings,
  apy: cloudApy,
  startDate: isoDate,
  /** Optional starting balance: a deposit on the start date. */
  startingBalance: optionalMoney,
  /** Linked portfolios only: the wallet that pays the starting balance (explicit). */
  walletId: optionalEntityId,
  /** The starting balance comes from the portfolio's cash (the investment wallet). */
  fromPortfolioCash: z.boolean({ error: tl('قيمة غير صالحة') }).optional().default(false),
  requestId,
}).superRefine((v, ctx) => {
  if (v.fromPortfolioCash && v.walletId) ctx.addIssue({ code: 'custom', path: ['walletId'], message: tl('اختر مصدراً واحداً: نقدية المحفظة الاستثمارية أو محفظة شخصية') });
  if (v.fromPortfolioCash && !v.startingBalance) ctx.addIssue({ code: 'custom', path: ['startingBalance'], message: tl('حدد الرصيد الابتدائي الذي سيُحوَّل من النقدية') });
});
export type CloudCreateInput = z.output<typeof cloudCreateSchema>;

export const cloudUpdateSchema = z.object(cloudSettings);
export type CloudUpdateInput = z.output<typeof cloudUpdateSchema>;

/** A new rate from a date on (today by default; never earlier — past days keep their rate). */
export const cloudRateSchema = z.object({ apy: cloudApy, effectiveFrom: optionalIsoDate });
export type CloudRateInput = z.output<typeof cloudRateSchema>;

export const cloudTransactionSchema = z
  .object({
    type: z.enum(CLOUD_TX_TYPES, { error: tl('نوع العملية غير صالح') }),
    amount: positiveMoney,
    date: isoDate,
    walletId: optionalEntityId,
    /** Deposit from / withdrawal to the portfolio's cash (the investment wallet), checked against it. */
    fromPortfolioCash: z.boolean({ error: tl('قيمة غير صالحة') }).optional().default(false),
    notes: optionalText(300),
    requestId,
  })
  .superRefine((v, ctx) => {
    if (v.type === 'return' && v.walletId) ctx.addIssue({ code: 'custom', path: ['walletId'], message: tl('العائد يُضاف للسحابة نفسها؛ لا يرتبط بمحفظة') });
    if (v.type === 'return' && v.fromPortfolioCash) ctx.addIssue({ code: 'custom', path: ['fromPortfolioCash'], message: tl('العائد يُضاف للسحابة نفسها؛ لا يأتي من النقدية') });
    if (v.fromPortfolioCash && v.walletId) ctx.addIssue({ code: 'custom', path: ['walletId'], message: tl('اختر مصدراً واحداً: نقدية المحفظة الاستثمارية أو محفظة شخصية') });
  });
export type CloudTransactionInput = z.output<typeof cloudTransactionSchema>;

export const cloudStatusSchema = z.object({ status: z.enum(['active', 'archived'], { error: tl('قيمة غير صالحة') }) });
export const cloudReverseSchema = z.object({ reason: requiredText(300) });
export const cloudQuerySchema = z.object({ portfolioId: z.coerce.number().int().positive().optional() });

// ---------------------------------------------------------------- API types

export interface CloudRecord {
  id: number;
  portfolioId: number;
  portfolioName: string;
  portfolioStatus: 'active' | 'archived';
  fundingMode: 'standalone' | 'linked';
  name: string;
  description: string | null;
  icon: CloudIcon;
  displayMode: CloudDisplayMode;
  returnMode: CloudReturnMode;
  goalAmount: MoneyString | null;
  monthlyTarget: MoneyString | null;
  plannedWithdrawalDate: IsoDate | null;
  startDate: IsoDate;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface CloudTransaction {
  id: number;
  cloudId: number;
  type: CloudTxType;
  date: IsoDate;
  amount: MoneyString;
  walletId: number | null;
  walletName: string | null;
  /** Moved from / to the portfolio's cash (a matching cloud_deposit / cloud_withdrawal is in the portfolio's ledger). */
  fromPortfolioCash: boolean;
  notes: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
}

export interface CloudRateRecord extends CloudRate {
  id: number;
  createdAt: string;
  updatedAt: string;
}

export interface CloudView {
  cloud: CloudRecord;
  replay: Omit<CloudReplay, 'series' | 'violations'>;
  projection: CloudProjection;
  /** Goal progress in percent of the balance (2 decimals), when a goal is set. */
  goalPercent: string | null;
}

export interface CloudsOverview {
  clouds: CloudView[];
  totals: { count: number; balance: MoneyString; deposited: MoneyString; netContributions: MoneyString; simulatedAccrued: MoneyString; recordedReturns: MoneyString; daily: MoneyString; month: MoneyString };
  asOf: IsoDate;
}

export interface CloudDetail extends CloudView {
  transactions: CloudTransaction[];
  rates: CloudRateRecord[];
  series: CloudPoint[];
  /** Changes of the cloud's settings and rates (audit log, newest first). */
  history: { table: string; action: string; changedAt: string; oldData: unknown; newData: unknown }[];
}
