import type { AdminCatalogOffering, AdminMarketOverview, AdminMarketSecurityPage, MarketExchange, MarketRun, MarketSettings, PriceSourcesOverview } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Admin: stock exchange reference data (global; never a user's records). */
export interface SecurityFilters {
  search: string;
  exchange: string;
  status: '' | 'active' | 'archived';
  source: '' | 'provider' | 'manual';
  missingArabic: boolean;
  sort: 'symbol' | 'name' | 'updated';
  page: number;
}

const KEY = ['admin', 'market'] as const;

export const useMarketOverview = () => useQuery({ queryKey: [...KEY, 'overview'], queryFn: () => api.get<AdminMarketOverview>('/admin/market/overview') });
export const useMarketExchanges = () => useQuery({ queryKey: [...KEY, 'exchanges'], queryFn: () => api.get<MarketExchange[]>('/admin/market/exchanges') });
/** The official offering calendar (IPOs, offerings, rights issues) with follower counts. */
export const useMarketOfferings = () => useQuery({ queryKey: [...KEY, 'offerings'], queryFn: () => api.get<AdminCatalogOffering[]>('/admin/market/offerings') });
export const useMarketRuns = () => useQuery({ queryKey: [...KEY, 'runs'], queryFn: () => api.get<MarketRun[]>('/admin/market/runs', { limit: 30 }) });
/** The automatic price sources: each one's last attempt (refreshed every minute while the page is open). */
export const usePriceSources = () =>
  useQuery({ queryKey: [...KEY, 'price-sources'], queryFn: () => api.get<PriceSourcesOverview>('/admin/market/price-sources'), refetchInterval: 60_000 });
/** Try every price source now (backups included); the answer is the page's new state. */
export function useCheckPriceSources() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<PriceSourcesOverview>('/admin/market/price-sources/check', {}),
    onSuccess: (data) => qc.setQueryData([...KEY, 'price-sources'], data),
  });
}
export const useMarketSecurities = (f: SecurityFilters, pageSize = 25) =>
  useQuery({
    queryKey: [...KEY, 'securities', f, pageSize],
    queryFn: () =>
      api.get<AdminMarketSecurityPage>('/admin/market/securities', {
        search: f.search || undefined,
        exchange: f.exchange || undefined,
        status: f.status || undefined,
        source: f.source || undefined,
        missingArabic: f.missingArabic ? 'true' : undefined,
        sort: f.sort,
        page: f.page,
        pageSize,
      }),
    placeholderData: keepPreviousData,
  });

function useMarketMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
}

export function useMarketMutations() {
  return {
    saveSettings: useMarketMutation((body: unknown) => api.put<MarketSettings>('/admin/market/settings', body)),
    sync: useMarketMutation(() => api.post<Record<string, unknown>>('/admin/market/sync', {})),
    createExchange: useMarketMutation((body: unknown) => api.post<MarketExchange[]>('/admin/market/exchanges', body)),
    updateExchange: useMarketMutation(({ code, body }: { code: string; body: unknown }) => api.put<MarketExchange[]>(`/admin/market/exchanges/${code}`, body)),
    exchangeStatus: useMarketMutation(({ code, status }: { code: string; status: 'active' | 'archived' }) => api.post<MarketExchange[]>(`/admin/market/exchanges/${code}/status`, { status })),
    createSecurity: useMarketMutation((body: unknown) => api.post<{ id: number }>('/admin/market/securities', body)),
    updateSecurity: useMarketMutation(({ id, body }: { id: number; body: unknown }) => api.put<{ id: number }>(`/admin/market/securities/${id}`, body)),
    securityStatus: useMarketMutation(({ id, status }: { id: number; status: 'active' | 'archived' }) => api.post<{ id: number; inUse: number }>(`/admin/market/securities/${id}/status`, { status })),
    createOffering: useMarketMutation((body: unknown) => api.post<{ id: number }>('/admin/market/offerings', body)),
    updateOffering: useMarketMutation(({ id, body }: { id: number; body: unknown }) => api.put<{ id: number }>(`/admin/market/offerings/${id}`, body)),
    offeringPhase: useMarketMutation(({ id, body }: { id: number; body: unknown }) => api.post<{ id: number }>(`/admin/market/offerings/${id}/phase`, body)),
    offeringStatus: useMarketMutation(({ id, status }: { id: number; status: 'published' | 'archived' }) => api.post<{ id: number }>(`/admin/market/offerings/${id}/status`, { status })),
  };
}
