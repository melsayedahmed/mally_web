/** Market data entered in bulk (EGX upgrade, phase 1): the price sheet, bulk saves, index values and adjusted series. */
import type {
  AutoPriceInfo,
  BenchmarkStatus,
  BulkIndexClosesInput,
  BulkPriceMethod,
  BulkPriceSheetRow,
  BulkPricesResult,
  CalendarEntry,
  FundamentalsView,
  MarketToday,
  PerformanceReport,
  ReferenceRatesInput,
  ReferenceSeriesView,
  TechnicalChartData,
  TradingJournal,
} from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t as tl } from '@pfm/shared';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { INVESTMENTS_KEY } from './hooks';

export interface BulkPriceRowInput {
  assetId?: number;
  symbol?: string;
  date: string;
  /** "HH:MM" Cairo for an intraday reading; null / absent for the day's close. */
  time?: string | null;
  price: string;
  open?: string | null;
  high?: string | null;
  low?: string | null;
  volume?: string | null;
}

export interface AssetAdjustedSeries {
  assetId: number;
  name: string;
  symbol: string | null;
  assetType: 'stock' | 'fund' | 'etf' | 'other';
  asOf: string;
  points: { date: string; raw: string; split: string; totalReturn: string; splitFactor: string; dividendFactor: string }[];
  bars: { date: string; open: string | null; high: string | null; low: string | null; volume: string | null }[];
  actions: { date: string; kind: 'split' | 'bonus' | 'spinoff'; factor: string | null }[];
  dividends: { assetId: number; exDate: string; perShare: string; approximate?: boolean }[];
  notes: { kind: 'dividend_without_prior_price' | 'dividend_date_approximate'; date: string; perShare: string }[];
  suspected: {
    date: string;
    previousDate: string;
    previousPrice: string;
    price: string;
    ratio: string;
    reading: { kind: 'bonus'; newShares: string; perShares: string; multiplier: string } | { kind: 'reverse_split'; multiplier: string } | { kind: 'unknown' };
  }[];
}

export type ReportQuery = { period: string } | { from: string; to: string };

/** One portfolio's performance report (returns, benchmarks, contributions, costs) over a period or dates. */
export const usePerformanceReport = (portfolioId: number | null, query: ReportQuery) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'performance-report', portfolioId, query],
    queryFn: () => api.get<PerformanceReport>(`/investments/portfolios/${portfolioId}/performance-report`, query),
    enabled: portfolioId !== null,
  });

export interface ReferenceRatesView {
  series: ReferenceSeriesView[];
  usdEgp: { date: string; value: string }[];
}
export const useReferenceRates = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'reference-rates'], queryFn: () => api.get<ReferenceRatesView>('/investments/reference-rates') });

export function useReferenceRateMutations() {
  const qc = useQueryClient();
  const onSuccess = () => void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY] });
  return {
    save: useMutation({ mutationFn: (input: ReferenceRatesInput) => api.post<{ saved: number; changed: number }>('/investments/reference-rates', input), onSuccess }),
    remove: useMutation({ mutationFn: ({ series, date }: { series: string; date: string }) => api.delete<{ removed: boolean }>(`/investments/reference-rates/${series}/${date}`), onSuccess }),
  };
}

export const useBulkPriceSheet = () =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'bulk-sheet'], queryFn: () => api.get<BulkPriceSheetRow[]>('/investments/prices/bulk-sheet') });

/** Every index with its group, kind and your latest entered value. */
/** The market today: every listed stock and the automatic indices (prices arrive about every 15 minutes in the session). */
export const useMarketToday = () =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'market-today'], queryFn: () => api.get<MarketToday>('/investments/market-today'), refetchInterval: 3 * 60_000, staleTime: 60_000 });
/** The indices whose values arrive automatically now (shown, not typed, from `since` on). */
export const useAutoIndices = () =>
  useQuery({ queryKey: ['market-benchmarks', 'auto'], queryFn: () => api.get<(AutoPriceInfo & { id: string })[]>('/investments/indices/auto'), staleTime: 60_000 });
export const useBenchmarkStatuses = () => useQuery({ queryKey: ['market-benchmarks'], queryFn: () => api.get<BenchmarkStatus[]>('/investments/benchmarks'), staleTime: 60_000 });

export const useAdjustedPrices = (assetId: number | null) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'adjusted-prices', assetId],
    queryFn: () => api.get<AssetAdjustedSeries>(`/investments/assets/${assetId}/adjusted-prices`),
    enabled: assetId !== null,
  });

/**
 * Check (dryRun) or save many prices; a save refreshes every investment view. When a portfolio's follow-up
 * (figures, decision check) failed after the save, it is run once more on its own — never the save — and the
 * user is told only if that fails too (the prices are saved either way).
 */
export function useBulkPrices() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ method, rows, dryRun }: { method: BulkPriceMethod; rows: BulkPriceRowInput[]; dryRun: boolean }) => {
      const result = await api.post<BulkPricesResult>(`/investments/prices/bulk${dryRun ? '?dryRun=true' : ''}`, { method, rows });
      const failed = result.followUp?.status === 'failed' ? result.followUp.failedPortfolios : [];
      const still: number[] = [];
      for (const id of failed) {
        const again = await api.send('POST', `/investments/portfolios/${id}/follow-up`).catch(() => null);
        if (again?.followUp?.status !== 'done' || again.followUp.decisionCheck === 'failed') still.push(id);
      }
      if (still.length) toast.info(tl('تم حفظ الأسعار، لكن تعذّر تحديث أرقام بعض المحافظ الآن. ستُحدَّث عند فتحها مرة أخرى.'));
      return result;
    },
    onSuccess: (data) => {
      if (!data.dryRun) void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY] });
    },
  });
}

/** Check (dryRun) or save many index values; a save refreshes the index charts and statuses. */
export function useBulkIndexCloses() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, dryRun }: { input: BulkIndexClosesInput; dryRun: boolean }) => api.post<BulkPricesResult>(`/investments/benchmarks/closes/bulk${dryRun ? '?dryRun=true' : ''}`, input),
    onSuccess: (data) => {
      if (data.dryRun) return;
      void qc.invalidateQueries({ queryKey: ['market-benchmarks'] });
      void qc.invalidateQueries({ queryKey: ['market-index-history'] });
      void qc.invalidateQueries({ queryKey: ['market-index-intraday'] });
      void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY] });
    },
  });
}

/** A stock's technical chart: bars, averages, RSI, MACD, relative strength and your trades (phase 4). */
export const useTechnicalChart = (assetId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'technical', assetId], queryFn: () => api.get<TechnicalChartData>(`/investments/assets/${assetId}/technical`) });

// ---------------------------------------------------------------- phase 5: fundamentals and the calendar

export const useFundamentals = (assetId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'fundamentals', assetId], queryFn: () => api.get<FundamentalsView>(`/investments/assets/${assetId}/fundamentals`) });

export function useFundamentalsMutations() {
  const qc = useQueryClient();
  const onSuccess = () => void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY, 'fundamentals'] });
  return {
    save: useMutation({ mutationFn: (body: unknown) => api.post('/investments/fundamentals', body), onSuccess }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/investments/fundamentals/${id}`), onSuccess }),
  };
}

export const useCalendar = (from: string, to: string) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'calendar', from, to], queryFn: () => api.get<CalendarEntry[]>('/investments/calendar', { from, to }) });

export function useCalendarMutations() {
  const qc = useQueryClient();
  const onSuccess = () => void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY, 'calendar'] });
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<{ id: number }>('/investments/calendar/events', body), onSuccess }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/investments/calendar/events/${id}`), onSuccess }),
  };
}

// ---------------------------------------------------------------- phase 6: the trading journal

export const useTradingJournal = (portfolioId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'trading-journal', portfolioId], queryFn: () => api.get<TradingJournal>(`/investments/portfolios/${portfolioId}/trading-journal`) });

export function useTradeReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: unknown }) => api.put(`/investments/transactions/${id}/review`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY, 'trading-journal'] }),
  });
}
