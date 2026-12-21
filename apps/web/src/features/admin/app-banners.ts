import type { AppBanner, AppBannerCreateInput, AppBannerUpdateInput } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Admin: the phone app's home banners (platform content; never a user's records). */
const KEY = ['admin', 'app-banners'] as const;

export const useAppBanners = () => useQuery({ queryKey: KEY, queryFn: () => api.get<AppBanner[]>('/admin/app-banners') });

export function useAppBannerMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: KEY });
  return {
    create: useMutation({ mutationFn: (body: AppBannerCreateInput) => api.post<AppBanner>('/admin/app-banners', body), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...body }: AppBannerUpdateInput & { id: number }) => api.patch<AppBanner>(`/admin/app-banners/${id}`, body), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/admin/app-banners/${id}`), onSuccess: done }),
  };
}
