import type { AdminAppUpdate, AppUpdateCreateInput, AppUpdateEdit, AppUpdatesList } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

const LIST_KEY = ['updates', 'list'] as const;
const UNREAD_KEY = ['updates', 'unread'] as const;
const ADMIN_KEY = ['admin', 'updates'] as const;

/** Published updates, newest first, with which are new for this account. */
export const useUpdates = () => useQuery({ queryKey: LIST_KEY, queryFn: () => api.get<AppUpdatesList>('/updates') });

/** How many updates were published since this account last opened the list (the sidebar's dot). */
export const useUpdatesUnread = (enabled = true) =>
  useQuery({ queryKey: UNREAD_KEY, queryFn: () => api.get<{ count: number }>('/updates/unread'), staleTime: 5 * 60_000, select: (d) => d.count, enabled });

/** The list was opened: nothing published so far is new any more (the page keeps showing what was new on this visit). */
export function useMarkUpdatesSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>('/updates/seen', {}),
    onSuccess: () => qc.setQueryData(UNREAD_KEY, { count: 0 }),
  });
}

export const useAdminUpdates = () => useQuery({ queryKey: ADMIN_KEY, queryFn: () => api.get<AdminAppUpdate[]>('/admin/updates') });

/** Every change refreshes the admin list and what accounts see. */
export function useAdminUpdateMutations() {
  const qc = useQueryClient();
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ADMIN_KEY }), qc.invalidateQueries({ queryKey: ['updates'] })]);
  return {
    create: useMutation({ mutationFn: (body: AppUpdateCreateInput) => api.post<AdminAppUpdate>('/admin/updates', body), onSuccess: refresh }),
    edit: useMutation({ mutationFn: ({ id, patch }: { id: number; patch: AppUpdateEdit }) => api.patch<AdminAppUpdate>(`/admin/updates/${id}`, patch), onSuccess: refresh }),
    publish: useMutation({ mutationFn: (id: number) => api.post<AdminAppUpdate>(`/admin/updates/${id}/publish`, {}), onSuccess: refresh }),
    unpublish: useMutation({ mutationFn: (id: number) => api.post<AdminAppUpdate>(`/admin/updates/${id}/unpublish`, {}), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/admin/updates/${id}`), onSuccess: refresh }),
  };
}
