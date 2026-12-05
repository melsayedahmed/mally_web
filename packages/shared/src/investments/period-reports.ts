/**
 * Stock-market period reports: the year in one page (realized results, dividends, fees and taxes — what you need for
 * your records and your tax return) and the month (return against the index and T-bills, best and worst stock, fees,
 * the change in sectors, the trades). Figures only from your records; the app does not compute a tax due.
 */
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import type { SectorWeight } from './risk-metrics';
import type { BenchmarkComparison, FeesReport } from './performance';

export interface AnnualStockLine {
  assetId: number;
  portfolioId: number;
  name: string;
  symbol: string | null;
  sales: number;
  proceeds: MoneyString;
  costOfSold: MoneyString;
  realized: MoneyString;
  dividendsNet: MoneyString;
}

export interface AnnualInvestmentReport {
  year: number;
  from: IsoDate;
  to: IsoDate;
  /** The year is not over yet (figures up to today). */
  partial: boolean;
  portfolios: { id: number; name: string }[];
  realized: { sales: number; proceeds: MoneyString; costOfSold: MoneyString; gains: MoneyString; losses: MoneyString; net: MoneyString; provisional: number };
  dividends: { count: number; gross: MoneyString; fees: MoneyString; taxes: MoneyString; net: MoneyString; unassigned: number };
  costs: {
    /** Commissions and fees on purchases and sales. */
    tradeFees: MoneyString;
    /** Taxes on purchases and sales (stamp duty and the like, as you recorded them). */
    tradeTaxes: MoneyString;
    /** Fees recorded on their own (bank transfer fees, custody, settlement...), the platform subscription excluded. */
    otherFees: MoneyString;
    /** The trading platform's subscription (e.g. Thndr's plan): a fee classified as such, kept apart from commissions. */
    platformSubscriptions: MoneyString;
    /** Taxes recorded on their own. */
    otherTaxes: MoneyString;
    total: MoneyString;
  };
  capital: { deposits: MoneyString; withdrawals: MoneyString; net: MoneyString };
  /** realized net + dividends net − fees and taxes recorded on their own. */
  netResult: MoneyString;
  stocks: AnnualStockLine[];
  byMonth: { month: string; realized: MoneyString; dividends: MoneyString; costs: MoneyString }[];
}

export interface MonthlyTrade {
  transactionId: number;
  date: IsoDate;
  type: 'buy' | 'sell';
  name: string;
  quantity: string;
  price: string;
  net: MoneyString;
  realized: MoneyString | null;
}

export interface MonthlyStockMove {
  assetId: number;
  name: string;
  symbol: string | null;
  gain: string;
  /** gain ÷ the money in the stock (start value + bought), percent; null when nothing was in it. */
  percent: string | null;
}

export interface MonthlyInvestmentReport {
  portfolioId: number;
  portfolioName: string;
  month: string;
  from: IsoDate;
  to: IsoDate;
  partial: boolean;
  /** Time-weighted return of the month (null without recorded values at both ends). */
  twr: string | null;
  gain: string | null;
  startValue: string | null;
  endValue: string | null;
  benchmarks: BenchmarkComparison[];
  best: MonthlyStockMove | null;
  worst: MonthlyStockMove | null;
  fees: FeesReport;
  sectors: { start: SectorWeight[]; end: SectorWeight[] };
  trades: MonthlyTrade[];
  dividendsNet: MoneyString;
}

/** Free accounts see the month's headline only. */
export interface MonthlyReportPreview {
  locked: true;
  portfolioId: number;
  portfolioName: string;
  month: string;
  twr: string | null;
}

export type MonthlyReportResponse = (MonthlyInvestmentReport & { locked: false }) | MonthlyReportPreview;

/** "YYYY-MM" → its first and last day. */
export function monthBounds(month: string): { first: IsoDate; last: IsoDate } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) as IsoDate;
  return { first: `${month}-01` as IsoDate, last };
}
