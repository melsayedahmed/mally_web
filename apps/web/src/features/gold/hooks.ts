import type { GoldOverview, GoldPrice, GoldTransactionItem, GoldWeightPriceItem } from '@pfm/shared';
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
  const invalidate = () => Promise.all(['gold', 'wallets', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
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
