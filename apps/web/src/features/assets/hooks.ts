import type { AssetCreate, AssetDetail, AssetRevalue, AssetSell, AssetUpdate, AssetsOverview } from '@pfm/shared';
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
