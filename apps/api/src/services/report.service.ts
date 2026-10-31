/**
 * Monthly financial report. Built from exactly the same dashboard overview
 * (same services, same engine) — the report adds no formula of its own beyond
 * buildMonthlyReport's combinations, and exports reuse the built report. In a
 * report view (default: the account's currency on its own).
 */
import { type MonthlyReport, type Period, buildMonthlyReport, monthlyReportRows, t, toCsv, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import type { ReportView } from './currency.service';
import { getDashboardOverview } from './dashboard.service';

export async function getMonthlyReport(q: Queryable, period: Period, market: MarketData = NO_MARKET_DATA, view?: ReportView): Promise<MonthlyReport> {
  return buildMonthlyReport(await getDashboardOverview(q, period, today(), market, view));
}

/**
 * CSV (opens in Excel) rendered from the same report object, with the
 * currency its amounts are in (and, for a consolidated view, the rates).
 */
export async function getMonthlyReportCsv(q: Queryable, period: Period, market: MarketData = NO_MARKET_DATA, view?: ReportView): Promise<string> {
  const report = await getMonthlyReport(q, period, market, view);
  const v = report.view;
  // An account in one currency gets the file exactly as before.
  const currencyRows: [string, string, string][] = v && (v.currencies.length > 1 || v.rates)
    ? [
        [t('العملة'), t('عملة الأرقام'), v.currency],
        ...(v.rates ?? []).map((r): [string, string, string] => [t('العملة'), t('سعر التحويل للعرض الموحد'), `1 ${r.base} = ${r.rate} ${r.quote}`]),
      ]
    : [];
  return toCsv([['القسم', 'البند', 'القيمة'], ...currencyRows, ...monthlyReportRows(report)]);
}
