import type { AnnualReport, CalendarResponse, CashFlowForecast, FinancialReports, IsoDate, MonthlyReport, NetWorthView, Period, SettlementListItem, SettlementPage } from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';

/**
 * Which currency a report is in (features/currency/view): `currency` — one
 * currency's own figures (omitted: the account's); with `rates` — every
 * currency consolidated into it at those rates.
 */
export interface ReportViewParams {
  currency?: string;
  rates?: string;
}

/** Today's net worth and its parts (the app's «صافي الثروة»; «صافي السيولة» works from its parts). */
export function useNetWorth() {
  return useQuery({ queryKey: ['insights', 'net-worth'], queryFn: () => api.get<NetWorthView>('/insights/net-worth'), staleTime: 0 });
}

/** The financial calendar's events from `from` to `to` (every kind, every status): «صافي السيولة» reads the money still coming and what falls due. */
export function useCalendarRange(from: IsoDate, to: IsoDate) {
  return useQuery({ queryKey: ['calendar', 'range', from, to], queryFn: () => api.get<CalendarResponse>(`/calendar?${new URLSearchParams({ from, to })}`), staleTime: 0 });
}

/** The cash-flow forecast (the app's «توقع التدفق النقدي»): «صافي السيولة» reads its average day of spending. */
export function useForecast() {
  return useQuery({ queryKey: ['insights', 'forecast'], queryFn: () => api.get<CashFlowForecast>('/insights/forecast'), staleTime: 0 });
}

/** Every open plain debt (not an installment loan), all pages: «صافي السيولة» reads their due dates. */
export function useOpenPlainDebts() {
  return useQuery({
    queryKey: ['debts', 'list', 'open-plain'],
    queryFn: async () => {
      const items: SettlementListItem[] = [];
      for (let page = 1; ; page++) {
        const r = await api.get<SettlementPage>('/debts', { status: 'open', debtType: 'simple', page, pageSize: 100 });
        items.push(...r.items);
        if (items.length >= r.total || r.items.length === 0) return items;
      }
    },
    staleTime: 0,
  });
}

/** Monthly report — built on the server from the dashboard overview (same engine). */
export function useMonthlyReport(period: Period, view: ReportViewParams = {}) {
  return useQuery({
    queryKey: ['reports', 'monthly', period.year, period.month, view],
    queryFn: () => api.get<MonthlyReport>('/reports/monthly', { year: period.year, month: period.month, ...view }),
    placeholderData: keepPreviousData,
    staleTime: 0, // reports combine every module; always refetch when opened
  });
}

export function useAnnualReport(year: number, view: ReportViewParams = {}) {
  return useQuery({
    queryKey: ['reports', 'annual', year, view],
    queryFn: () => api.get<AnnualReport & { view?: MonthlyReport['view'] }>('/reports/annual', { year, ...view }),
    placeholderData: keepPreviousData,
    staleTime: 0, // reports combine every module; always refetch when opened
  });
}

/** Download URL for the CSV export (opens in Excel with Arabic intact). */
export const monthlyReportCsvUrl = (period: Period, view: ReportViewParams = {}) =>
  `/api/reports/monthly/export.csv?${new URLSearchParams({ year: String(period.year), month: String(period.month), ...view }).toString()}`;

export type ReportScope = 'month' | 'year';

/** Consumption, accrual expenses, cash flow, savings rate and financing costs — the month or the whole year. */
export function useFinancialReports(period: Period, scope: ReportScope, view: ReportViewParams = {}) {
  return useQuery({
    queryKey: ['reports', 'financial', scope, period.year, scope === 'month' ? period.month : 0, view],
    queryFn: () => api.get<FinancialReports & { view?: MonthlyReport['view'] }>('/reports/financial', { year: period.year, month: period.month, scope, ...view }),
    placeholderData: keepPreviousData,
    staleTime: 0, // reports combine every module; always refetch when opened
  });
}
