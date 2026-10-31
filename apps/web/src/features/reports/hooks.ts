import type { AnnualReport, FinancialReports, MonthlyReport, Period } from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Monthly report — built on the server from the dashboard overview (same engine). */
export function useMonthlyReport(period: Period) {
  return useQuery({
    queryKey: ['reports', 'monthly', period.year, period.month],
    queryFn: () => api.get<MonthlyReport>('/reports/monthly', { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
    staleTime: 0, // reports combine every module; always refetch when opened
  });
}

export function useAnnualReport(year: number) {
  return useQuery({
    queryKey: ['reports', 'annual', year],
    queryFn: () => api.get<AnnualReport>('/reports/annual', { year }),
    placeholderData: keepPreviousData,
    staleTime: 0, // reports combine every module; always refetch when opened
  });
}

/** Download URL for the CSV export (opens in Excel with Arabic intact). */
export const monthlyReportCsvUrl = (period: Period) => `/api/reports/monthly/export.csv?year=${period.year}&month=${period.month}`;

export type ReportScope = 'month' | 'year';

/** Consumption, accrual expenses, cash flow, savings rate and financing costs — the month or the whole year. */
export function useFinancialReports(period: Period, scope: ReportScope) {
  return useQuery({
    queryKey: ['reports', 'financial', scope, period.year, scope === 'month' ? period.month : 0],
    queryFn: () => api.get<FinancialReports>('/reports/financial', { year: period.year, month: period.month, scope }),
    placeholderData: keepPreviousData,
    staleTime: 0, // reports combine every module; always refetch when opened
  });
}
