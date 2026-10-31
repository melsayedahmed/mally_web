import type { ConversionSide, DashboardOverview, ExpenseCategory, MonthlySummary, Period, WalletMovementKind } from '@pfm/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { ReportViewParams } from '../reports/hooks';

export function useMonthlySummary(period: Period) {
  return useQuery({
    queryKey: ['dashboard', period.year, period.month],
    queryFn: () => api.get<MonthlySummary>('/dashboard', { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => api.get<ExpenseCategory[]>('/categories'),
    staleTime: 5 * 60_000,
  });
}

/** The full dashboard for the selected month/year (all monthly sections follow the period). */
export function useDashboardOverview(period: Period, view: ReportViewParams = {}) {
  return useQuery({
    queryKey: ['dashboard', 'overview', period.year, period.month, view],
    queryFn: () => api.get<DashboardOverview>('/dashboard/overview', { year: period.year, month: period.month, ...view }),
    placeholderData: keepPreviousData,
  });
}

/** One wallet movement of the month, as returned by GET /api/ledger. */
export interface LedgerEntry {
  kind: WalletMovementKind;
  sourceId: number;
  walletId: number;
  walletName: string;
  /** The wallet's currency: `amount` is in it. */
  currency: string;
  date: string;
  amount: string;
  description: string | null;
  createdAt: string;
  /** Transfer rows: the fee recorded with the transfer (its own expense row) and who paid it. */
  transferFee: string | null;
  transferFeePayer: 'source' | 'destination' | null;
  /** Expense rows: the fee charged with the expense (its own expense row). */
  expenseFee: string | null;
  /** A conversion: the other wallet's side and the rate. */
  conversion: ConversionSide | null;
}

/** Every wallet movement of the selected month, newest first (recent activity). */
export function useLedger(period: Period) {
  return useQuery({
    // Under 'dashboard' so every mutation that refreshes the dashboard refreshes this too.
    queryKey: ['dashboard', 'ledger', period.year, period.month],
    queryFn: () => api.get<LedgerEntry[]>('/ledger', { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}
