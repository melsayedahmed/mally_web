import type { GoldCalculatorView, GoldKarat, GoldOverview, Metal, MetalPurity, GoldPrice, GoldPriceHistory, GoldReport, GoldSaleItem, GoldTransactionItem, GoldWeightPriceItem } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** One metal's overview (gold and silver are fetched and shown apart). */
export function useGold(metal: Metal = 'gold') {
  return useQuery({ queryKey: ['gold', 'overview', metal], queryFn: () => api.get<GoldOverview>('/gold', { metal }) });
}

export function useWeightPrices() {
  return useQuery({ queryKey: ['gold', 'weight-prices'], queryFn: () => api.get<GoldWeightPriceItem[]>('/gold/weight-prices') });
}

/** The profit and loss report for the given filters (unset ones are left out of the query). */
export function useGoldReport(filters: Record<string, string | number | undefined>) {
  return useQuery({ queryKey: ['gold', 'report', filters], queryFn: () => api.get<GoldReport>('/gold/report', filters), placeholderData: keepPreviousData });
}

/** One karat's (or silver fineness's) recorded prices (refreshed with every gold or silver change, as it sits under the ['gold'] key). */
export function useGoldPriceHistory(metal: Metal, karat: MetalPurity) {
  return useQuery({ queryKey: ['gold', 'price-history', metal, karat], queryFn: () => api.get<GoldPriceHistory>('/gold/prices/history', { metal, karat }), placeholderData: keepPreviousData });
}

/** Purchases and sales with a wallet change its balance, so wallets and the dashboard refresh too. */
export function useGoldMutations() {
  const qc = useQueryClient();
  const invalidate = () => Promise.all(['gold', 'wallets', 'dashboard', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<GoldTransactionItem>('/gold', body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<GoldTransactionItem>(`/gold/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/gold/${id}`), onSuccess: invalidate }),
    createSale: useMutation({ mutationFn: (body: unknown) => api.post<GoldSaleItem>('/gold/sales', body), onSuccess: invalidate }),
    updateSale: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<GoldSaleItem>(`/gold/sales/${id}`, patch),
      onSuccess: invalidate,
    }),
    removeSale: useMutation({ mutationFn: (id: number) => api.delete(`/gold/sales/${id}`), onSuccess: invalidate }),
    setWeightPrice: useMutation({
      mutationFn: (body: unknown) => api.put<GoldWeightPriceItem[]>('/gold/weight-prices', body),
      onSuccess: invalidate,
    }),
    removeWeightPrice: useMutation({
      mutationFn: (id: number) => api.delete(`/gold/weight-prices/${id}`),
      onSuccess: invalidate,
    }),
    setMarketPrice: useMutation({ mutationFn: (body: unknown) => api.put<GoldPrice[]>('/gold/prices', body), onSuccess: invalidate }),
  };
}

const calculatorKey = (karat: GoldKarat) => ['gold', 'calculator', karat];

/** The account's gold calculator of one karat (حاسبة الذهب, 24 by default): that karat's L2 / L3 and its rows with buy and sell prices. */
export function useGoldCalculator(karat: GoldKarat = 24) {
  return useQuery({ queryKey: calculatorKey(karat), queryFn: () => api.get<GoldCalculatorView>(`/gold/calculator?karat=${karat}`) });
}

/** Rows value the gold (pieces of their karat and exact weight), so the gold page, the dashboard and the reports refresh too. */
export function useGoldCalculatorMutations() {
  const qc = useQueryClient();
  const refresh = (view: GoldCalculatorView) => {
    qc.setQueryData(calculatorKey(view.karat), view);
    return Promise.all(['gold', 'dashboard', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  };
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<GoldCalculatorView>('/gold/calculator', body), onSuccess: refresh }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<GoldCalculatorView>(`/gold/calculator/${id}`, patch),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete<GoldCalculatorView>(`/gold/calculator/${id}`), onSuccess: refresh }),
  };
}
