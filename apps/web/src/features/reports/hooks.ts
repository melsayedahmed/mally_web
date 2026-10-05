import type { AnnualReport, MonthlyReport, Period } from '@pfm/shared';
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
