import type { GoldCalculatorView, GoldOverview, GoldPrice, GoldTransactionItem, GoldWeightPriceItem } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useGold() {
  return useQuery({ queryKey: ['gold', 'overview'], queryFn: () => api.get<GoldOverview>('/gold') });
}

export function useWeightPrices() {
  return useQuery({ queryKey: ['gold', 'weight-prices'], queryFn: () => api.get<GoldWeightPriceItem[]>('/gold/weight-prices') });
}

/** Purchases paid from a wallet change its balance, so wallets and the dashboard refresh too. */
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

const CALCULATOR_KEY = ['gold', 'calculator'];

/** The account's gold calculator (حاسبة الذهب): L2 / L3 and its rows with buy and sell prices. */
export function useGoldCalculator() {
  return useQuery({ queryKey: CALCULATOR_KEY, queryFn: () => api.get<GoldCalculatorView>('/gold/calculator') });
}

/** Rows value the gold (exact-weight 24K purchases), so the gold page, the dashboard and the reports refresh too. */
export function useGoldCalculatorMutations() {
  const qc = useQueryClient();
  const refresh = (view: GoldCalculatorView) => {
    qc.setQueryData(CALCULATOR_KEY, view);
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
