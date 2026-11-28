import type { AssetCreate, AssetDetail, AssetPaymentInput, AssetPaymentLineInput, AssetPaymentSeriesInput, AssetPlanView, AssetRevalue, AssetSell, AssetUpdate, AssetsOverview, TimeShareYearInput } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export const useAssets = () => useQuery({ queryKey: ['assets'], queryFn: () => api.get<AssetsOverview>('/assets') });

export const useAsset = (id: number | null) =>
  useQuery({ queryKey: ['assets', id], queryFn: () => api.get<AssetDetail>(`/assets/${id}`), enabled: id !== null });

/** Every change reloads the assets and the figures built on them (dashboard, reports: net worth). */
export function useAssetMutations() {
  const qc = useQueryClient();
  const onSuccess = () => Promise.all(['assets', 'dashboard', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (v: AssetCreate) => api.post<AssetDetail>('/assets', v), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...v }: AssetUpdate & { id: number }) => api.put<AssetDetail>(`/assets/${id}`, v), onSuccess }),
    revalue: useMutation({ mutationFn: ({ id, ...v }: AssetRevalue & { id: number }) => api.post<AssetDetail>(`/assets/${id}/valuations`, v), onSuccess }),
    sell: useMutation({ mutationFn: ({ id, ...v }: AssetSell & { id: number }) => api.post<AssetDetail>(`/assets/${id}/sell`, v), onSuccess }),
    unsell: useMutation({ mutationFn: (id: number) => api.delete<AssetDetail>(`/assets/${id}/sell`), onSuccess }),
    setStatus: useMutation({ mutationFn: ({ id, status }: { id: number; status: 'owned' | 'archived' }) => api.put<AssetDetail>(`/assets/${id}/status`, { status }), onSuccess }),
  };
}

// ---------------------------------------------------------------- payment plan

export const assetPlanKey = (id: number) => ['assets', id, 'plan'] as const;
export const useAssetPlan = (id: number) => useQuery({ queryKey: assetPlanKey(id), queryFn: () => api.get<AssetPlanView>(`/assets/${id}/plan`) });

/**
 * Every write returns the whole plan view. A payment from a wallet moves its balance (and maintenance /
 * fees add an expense), so wallets, transactions, the dashboard and reports reload too.
 */
function usePlanMutation<V>(id: number, fn: (v: V) => Promise<AssetPlanView>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data: AssetPlanView) => {
      qc.setQueryData(assetPlanKey(id), data);
      return Promise.all(['assets', 'dashboard', 'reports', 'wallets', 'expenses', 'transactions', 'calendar'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
}

export function usePlanMutations(id: number) {
  const base = `/assets/${id}`;
  return {
    addLine: usePlanMutation(id, (v: AssetPaymentLineInput) => api.post<AssetPlanView>(`${base}/plan/lines`, v)),
    updateLine: usePlanMutation(id, ({ lineId, ...v }: AssetPaymentLineInput & { lineId: number }) => api.put<AssetPlanView>(`${base}/plan/lines/${lineId}`, v)),
    reschedule: usePlanMutation(id, ({ lineId, ...v }: { lineId: number; dueDate: string; notes?: string | null }) => api.post<AssetPlanView>(`${base}/plan/lines/${lineId}/reschedule`, v)),
    deleteLine: usePlanMutation(id, (lineId: number) => api.delete<AssetPlanView>(`${base}/plan/lines/${lineId}`)),
    addSeries: usePlanMutation(id, (v: AssetPaymentSeriesInput) => api.post<AssetPlanView>(`${base}/plan/series`, v)),
    deleteSeries: usePlanMutation(id, (seriesId: number) => api.delete<AssetPlanView>(`${base}/plan/series/${seriesId}`)),
    pay: usePlanMutation(id, (v: AssetPaymentInput) => api.post<AssetPlanView>(`${base}/payments`, v)),
    reverse: usePlanMutation(id, ({ paymentId, reason }: { paymentId: number; reason: string }) => api.post<AssetPlanView>(`${base}/payments/${paymentId}/reverse`, { reason })),
    correct: usePlanMutation(id, ({ paymentId, reason, payment }: { paymentId: number; reason: string; payment: AssetPaymentInput }) => api.post<AssetPlanView>(`${base}/payments/${paymentId}/correct`, { reason, payment })),
    addDocument: usePlanMutation(id, (v: { name: string; type: string; data: string }) => api.post<AssetPlanView>(`${base}/documents`, v)),
    deleteDocument: usePlanMutation(id, (documentId: number) => api.delete<AssetPlanView>(`${base}/documents/${documentId}`)),
    addUpdate: usePlanMutation(id, (v: { date: string; text: string }) => api.post<AssetPlanView>(`${base}/updates`, v)),
    deleteUpdate: usePlanMutation(id, (updateId: number) => api.delete<AssetPlanView>(`${base}/updates/${updateId}`)),
    setYear: usePlanMutation(id, (v: TimeShareYearInput) => api.put<AssetPlanView>(`${base}/timeshare/years`, v)),
    deleteYear: usePlanMutation(id, (year: number) => api.delete<AssetPlanView>(`${base}/timeshare/years/${year}`)),
  };
}
