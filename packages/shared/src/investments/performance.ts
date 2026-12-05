/**
 * Performance measurement (EGX upgrade, phase 2): the money-weighted return (XIRR) beside the time-weighted one, and the
 * Egyptian benchmarks a stock portfolio has to beat — treasury bills / certificates (was the risk worth it?), inflation
 * (the real return) and the dollar (a gain in pounds can be a loss in dollars).
 *
 * Everything is computed from recorded values only. A benchmark without data for the whole period is "not available"
 * with the reason — never filled in, never estimated from another series.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal, Money } from '../money';
import { isoDate } from '../validation/primitives';
import { t } from '../i18n';
import type { PerformancePoint } from './engine';
import { valuePoints } from './insights';

// ---------------------------------------------------------------- reference series (entered by you)

export type ReferenceKind = 'yield' | 'inflation_rate' | 'index_level';

/** The Egyptian reference series you can record. Yields and inflation in annual %; the CPI as its level. */
export const REFERENCE_SERIES = [
  { id: 'tbill_91', kind: 'yield', label: t('أذون الخزانة 91 يوم'), hint: t('متوسط العائد السنوي في آخر عطاء (%)') },
  { id: 'tbill_182', kind: 'yield', label: t('أذون الخزانة 182 يوم'), hint: t('متوسط العائد السنوي في آخر عطاء (%)') },
  { id: 'tbill_364', kind: 'yield', label: t('أذون الخزانة 364 يوم'), hint: t('متوسط العائد السنوي في آخر عطاء (%)') },
  { id: 'bank_certificate', kind: 'yield', label: t('شهادات البنوك'), hint: t('العائد السنوي لشهادة تختارها للمقارنة (%)') },
  { id: 'cbe_deposit', kind: 'yield', label: t('سعر الإيداع لليلة واحدة (البنك المركزي)'), hint: t('العائد السنوي (%)') },
  { id: 'inflation_yoy', kind: 'inflation_rate', label: t('التضخم السنوي (الحضر)'), hint: t('معدل التضخم السنوي المعلن للشهر (%)') },
  { id: 'cpi_index', kind: 'index_level', label: t('الرقم القياسي لأسعار المستهلكين'), hint: t('قيمة الرقم القياسي المعلنة للشهر') },
] as const;
export type ReferenceSeriesId = (typeof REFERENCE_SERIES)[number]['id'];
export const referenceSeriesIdSchema = z.enum(REFERENCE_SERIES.map((s) => s.id) as [ReferenceSeriesId, ...ReferenceSeriesId[]], { error: t('سلسلة غير معروفة') });

const rateValue = z
  .union([z.string(), z.number()], { error: t('القيمة رقم بحد أقصى 6 منازل عشرية') })
  .transform((v) => String(v).trim().replace(/,/g, ''))
  .refine((v) => /^-?\d{1,6}(\.\d{1,6})?$/.test(v) && Number(v) > -100, { error: t('القيمة رقم بحد أقصى 6 منازل عشرية') });

export const referenceRatesSchema = z.object({
  rows: z
    .array(z.object({ series: referenceSeriesIdSchema, date: isoDate, value: rateValue }))
    .min(1, { error: t('لا توجد قيم لحفظها') })
    .max(5000, { error: t('الحد الأقصى {0} صف في المرة', ['5000']) }),
});
export type ReferenceRatesInput = z.output<typeof referenceRatesSchema>;

export interface ReferencePoint {
  date: IsoDate;
  value: string;
}
export interface ReferenceSeriesView {
  id: ReferenceSeriesId;
  kind: ReferenceKind;
  points: ReferencePoint[];
}

// ---------------------------------------------------------------- helpers

const DAY = 86_400_000;
const days = (a: IsoDate, b: IsoDate) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY;
const addDay = (d: IsoDate, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10) as IsoDate;
const pctOf = (ratio: FinanceDecimal) => ratio.times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
const latestOnOrBefore = (points: readonly ReferencePoint[], date: IsoDate) => {
  let found: ReferencePoint | null = null;
  for (const p of points) {
    if (p.date > date) break;
    found = p;
  }
  return found;
};

export type Unavailable = { available: false; reason: 'no_data' | 'starts_after' | 'too_short' | 'no_solution' | 'no_flows' };
const no = (reason: Unavailable['reason']): Unavailable => ({ available: false, reason });

/** An annual rate from a period return over `d` days, percent (null for less than a day). */
export function annualize(periodPct: string, d: number): string | null {
  if (d < 1) return null;
  const f = 1 + Number(periodPct) / 100;
  if (f <= 0) return null;
  return (100 * (f ** (365 / d) - 1)).toFixed(2);
}

// ---------------------------------------------------------------- money-weighted return

export interface CashFlow {
  date: IsoDate;
  /** From your side: money you put in is negative, money (or value) you get back positive. */
  amount: number;
}

/**
 * The annual rate r with Σ amount ÷ (1 + r)^(years since the first flow) = 0 (XIRR), or null when the flows have no
 * solution (all of one sign) or it cannot be found. Newton's method, falling back to bisection.
 */
export function xirr(flows: readonly CashFlow[]): number | null {
  const list = flows.filter((f) => f.amount !== 0).sort((a, b) => a.date.localeCompare(b.date));
  if (!list.some((f) => f.amount < 0) || !list.some((f) => f.amount > 0)) return null;
  const t0 = list[0]!.date;
  const yrs = list.map((f) => days(t0, f.date) / 365);
  const npv = (r: number) => list.reduce((s, f, i) => s + f.amount / (1 + r) ** yrs[i]!, 0);
  const dnpv = (r: number) => list.reduce((s, f, i) => s - (yrs[i]! * f.amount) / (1 + r) ** (yrs[i]! + 1), 0);
  let r = 0.1;
  for (let i = 0; i < 100; i++) {
    const v = npv(r);
    const d = dnpv(r);
    if (!Number.isFinite(v) || !Number.isFinite(d) || d === 0) break;
    const next = r - v / d;
    if (next <= -0.999999) break;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  // Bisection over a wide range.
  let lo = -0.9999;
  let hi = 100;
  let flo = npv(lo);
  if (!Number.isFinite(flo) || flo * npv(hi) > 0) return null;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-9 || hi - lo < 1e-12) return mid;
    if (flo * fm < 0) hi = mid;
    else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

export type MoneyWeighted =
  | { available: true; annual: string; period: string; days: number; flows: number; baselineDate: IsoDate; endDate: IsoDate }
  | Unavailable;

/**
 * The money-weighted return of a recorded value series over (from, to]: the value at the start is put in, every
 * change in net capital invested is a flow on its date, and the value at the end is taken out. `annual` is XIRR;
 * `period` is the same rate over the period's length. It answers "what happened to my money" — the timing of your
 * deposits and withdrawals counts, unlike the time-weighted return.
 */
export function moneyWeightedReturn(series: readonly PerformancePoint[], from: IsoDate | null, to: IsoDate): MoneyWeighted {
  const points = valuePoints(series).filter((p) => p.date <= to);
  if (points.length < 2) return no('no_data');
  let b = 0;
  if (from !== null) for (let i = 0; i < points.length; i++) if (points[i]!.date <= from) b = i;
  const w = points.slice(b);
  if (w.length < 2) return no('too_short');
  const start = w[0]!;
  const end = w[w.length - 1]!;
  const span = days(start.date, end.date);
  if (span < 1) return no('too_short');
  const flows: CashFlow[] = [];
  if (Money.of(start.value).isPositive()) flows.push({ date: start.date, amount: -Number(start.value) });
  for (let i = 1; i < w.length; i++) {
    const d = Number(Money.of(w[i]!.netInvested).minus(w[i - 1]!.netInvested).toString());
    if (d !== 0) flows.push({ date: w[i]!.date, amount: -d });
  }
  flows.push({ date: end.date, amount: Number(end.value) });
  const r = xirr(flows);
  if (r === null) return no(flows.length < 2 ? 'no_flows' : 'no_solution');
  const first = flows.find((f) => f.amount !== 0)!.date;
  const len = days(first, end.date);
  return {
    available: true,
    annual: (r * 100).toFixed(2),
    period: (100 * ((1 + r) ** (len / 365) - 1)).toFixed(2),
    days: len,
    flows: flows.length,
    baselineDate: start.date,
    endDate: end.date,
  };
}

// ---------------------------------------------------------------- benchmarks from yields and inflation

export type Measured = { available: true; percent: string; method?: 'cpi' | 'annual_rate'; from: IsoDate; to: IsoDate } | Unavailable;

/**
 * What holding a yield instrument (treasury bills, a certificate, the CBE deposit rate) would have earned over
 * (from, to]: every day accrues 1/365 of the latest recorded annual yield on or before it. Needs a yield recorded on
 * or before the start; otherwise not available (the rate is never assumed).
 */
export function yieldReturn(points: readonly ReferencePoint[], from: IsoDate, to: IsoDate): Measured {
  if (!points.length) return no('no_data');
  if (!latestOnOrBefore(points, from)) return no('starts_after');
  if (to <= from) return no('too_short');
  let f = new FinanceDecimal(1);
  for (let d = addDay(from, 1); d <= to; d = addDay(d, 1)) {
    const r = latestOnOrBefore(points, d)!;
    f = f.times(new FinanceDecimal(1).plus(new FinanceDecimal(r.value).dividedBy(36500)));
  }
  return { available: true, percent: pctOf(f.minus(1)), from, to };
}

/**
 * Inflation over (from, to]: from the CPI level when it is recorded at (or before) both ends — exact; otherwise from
 * the annual inflation rates, each day compounding the latest rate's daily share (an approximation, labelled so).
 */
export function inflationOver(cpi: readonly ReferencePoint[], annual: readonly ReferencePoint[], from: IsoDate, to: IsoDate): Measured {
  if (to <= from) return no('too_short');
  const a = latestOnOrBefore(cpi, from);
  const b = latestOnOrBefore(cpi, to);
  if (a && b && b.date > a.date) return { available: true, percent: pctOf(new FinanceDecimal(b.value).dividedBy(a.value).minus(1)), method: 'cpi', from, to };
  if (!annual.length) return no(cpi.length ? 'starts_after' : 'no_data');
  if (!latestOnOrBefore(annual, from)) return no('starts_after');
  let f = 1;
  for (let d = addDay(from, 1); d <= to; d = addDay(d, 1)) f *= (1 + Number(latestOnOrBefore(annual, d)!.value) / 100) ** (1 / 365);
  return { available: true, percent: (100 * (f - 1)).toFixed(2), method: 'annual_rate', from, to };
}

/** The return after inflation: (1 + nominal) ÷ (1 + inflation) − 1, percent. */
export function realReturn(nominalPct: string, inflationPct: string): string {
  return pctOf(new FinanceDecimal(1).plus(new FinanceDecimal(nominalPct).dividedBy(100)).dividedBy(new FinanceDecimal(1).plus(new FinanceDecimal(inflationPct).dividedBy(100))).minus(1));
}

/** The same return measured in dollars, with the pound's rate (EGP per USD) at both ends: (1 + r) × start ÷ end − 1. */
export function dollarReturn(egpPct: string, rateFrom: string, rateTo: string): string {
  return pctOf(new FinanceDecimal(1).plus(new FinanceDecimal(egpPct).dividedBy(100)).times(rateFrom).dividedBy(rateTo).minus(1));
}

/** The pound's change against the dollar over the period, percent (negative = the pound lost value). */
export function poundChange(rateFrom: string, rateTo: string): string {
  return pctOf(new FinanceDecimal(rateFrom).dividedBy(rateTo).minus(1));
}

// ---------------------------------------------------------------- the report (computed by the API)

export interface BenchmarkComparison {
  id: string;
  label: string;
  /** index (EGX30, EGX30 TR, ...), yield (bills, certificates), inflation. */
  kind: 'index' | 'yield';
  result: Measured;
  /** Portfolio TWR − benchmark, percentage points (null when either is missing). */
  difference: string | null;
}

export interface AssetContribution {
  assetId: number;
  name: string;
  symbol: string | null;
  /** Value at the start and end of the period (0 when not held then). */
  startValue: string;
  endValue: string;
  /** Bought, sold (net of fees) and dividends received (net) in the period. */
  bought: string;
  sold: string;
  dividends: string;
  /** endValue − startValue − bought + sold + dividends. */
  gain: string;
  /** Realized on the sales in the period; the rest of the gain is unrealized (a change in value still held). */
  realized: string;
  unrealized: string;
  /** gain ÷ the portfolio's average capital in the period, percentage points (its share of the portfolio's return). */
  contribution: string | null;
}

export interface FeesReport {
  /** Commissions and taxes on trades, separate fee / tax entries, and taxes withheld from dividends. */
  tradeFees: string;
  tradeTaxes: string;
  /** Stand-alone fees and taxes, the platform subscription excluded. */
  otherFees: string;
  /** Stand-alone fees classified as the trading platform's subscription (e.g. Thndr's plan). */
  platformSubscriptions: string;
  dividendTaxes: string;
  total: string;
  /** total ÷ the period's average capital, percent: how much of the return the costs took. */
  dragPercent: string | null;
  /** Bought + sold in the period. */
  traded: string;
  /** min(bought, sold) ÷ average capital (annualized over the period), percent. */
  turnoverPercent: string | null;
}

export interface CapitalView {
  /** The portfolio's first recorded value (its inception) and the period measured. */
  inception: IsoDate | null;
  from: IsoDate;
  to: IsoDate;
  startValue: string;
  /** Capital deposits and withdrawals recorded in the period, gross (a move to savings and back counts both ways). */
  deposits: string;
  withdrawals: string;
  /** Net capital added (deposits − withdrawals, savings clouds included), as the value series measures it. */
  netFlows: string;
  endValue: string;
  /** endValue − startValue − netFlows. */
  gain: string;
  peakCapital: string;
  /** gain ÷ peakCapital, percent. */
  capitalReturn: string | null;
  /** Where the gain came from: sales realized in the period, the change in value of what is still held, dividends
   *  (net), stand-alone costs (fees and taxes recorded on their own, the platform subscription included), and any rest
   *  (e.g. cash moved to / from savings clouds, rounding) so the parts add up to the gain. */
  realized: string;
  unrealized: string;
  dividends: string;
  standaloneCosts: string;
  other: string;
  /** Commissions and taxes paid on trades in the period (already inside realized / unrealized). */
  tradeCosts: string;
}

export interface PerformanceReport {
  portfolioId: number;
  asOf: IsoDate;
  from: IsoDate | null;
  to: IsoDate;
  period: string;
  /** Time-weighted (your choices) and money-weighted (your money) returns. */
  twr: {
    available: boolean;
    percent: string | null;
    annual: string | null;
    baselineDate: IsoDate | null;
    endDate: IsoDate | null;
    gain: string | null;
    startValue: string | null;
    endValue: string | null;
    netFlows: string | null;
    /** The period starts from a tiny balance: the TWR measured from the first day the value reached the threshold. */
    smallStart?: { threshold: string; startValue: string; adjustedBaselineDate: IsoDate | null; adjustedTwr: string | null } | null;
  };
  /**
   * The money view of the period — the primary figures: what you put in and took out, the value, the gain and where
   * it came from, and the return on invested capital (gain ÷ the most capital that was in the portfolio).
   */
  capital?: CapitalView | null;
  mwr: MoneyWeighted;
  benchmarks: BenchmarkComparison[];
  inflation: Measured;
  real: string | null;
  dollar: { available: true; percent: string; poundChange: string; rateFrom: string; rateTo: string; dateFrom: IsoDate; dateTo: IsoDate } | Unavailable;
  contributions: AssetContribution[];
  /** Average capital the contributions and the costs are measured against (Modified Dietz denominator). */
  averageCapital: string | null;
  fees: FeesReport;
}
