/**
 * Monthly financial report. Built from exactly the same dashboard overview
 * (same services, same engine) — the report adds no formula of its own beyond
 * buildMonthlyReport's combinations, and exports reuse the built report.
 */
import { type MonthlyReport, type Period, buildMonthlyReport, monthlyReportRows, toCsv } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { getDashboardOverview } from './dashboard.service';

export async function getMonthlyReport(q: Queryable, period: Period): Promise<MonthlyReport> {
  return buildMonthlyReport(await getDashboardOverview(q, period));
}

/** CSV (opens in Excel) rendered from the same report object. */
export async function getMonthlyReportCsv(q: Queryable, period: Period): Promise<string> {
  const report = await getMonthlyReport(q, period);
  return toCsv([['القسم', 'البند', 'القيمة'], ...monthlyReportRows(report)]);
}
