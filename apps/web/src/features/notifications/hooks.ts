import type { NotificationCategory, NotificationItem, NotificationPage, NotificationPreferences, NotificationSummary, ReminderFeature } from '@pfm/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

const KEY = ['notifications'] as const;

/** Header bell: unread count + latest few; refreshed every minute and when the tab regains focus. */
export const useNotificationSummary = () =>
  useQuery({
    queryKey: [...KEY, 'summary'],
    queryFn: () => api.get<NotificationSummary>('/notifications/summary'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
  });

export interface NotificationFilters {
  status: 'all' | 'unread' | 'read';
  category: '' | NotificationCategory;
  /** Reminders of one feature, or all reminders ('reminders'). */
  feature: '' | ReminderFeature | 'reminders';
  search: string;
}

export const useNotificationList = (f: NotificationFilters) =>
  useInfiniteQuery({
    queryKey: [...KEY, 'list', f],
    queryFn: ({ pageParam }) =>
      api.get<NotificationPage>('/notifications', {
        status: f.status,
        category: f.category || undefined,
        feature: f.feature || undefined,
        search: f.search || undefined,
        before: pageParam,
        limit: 20,
      }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export function useNotificationActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const markRead = useMutation({ mutationFn: (id: number) => api.post<NotificationItem>(`/notifications/${id}/read`, {}), onSuccess: refresh });
  const markAllRead = useMutation({ mutationFn: () => api.post<{ updated: number }>('/notifications/read-all', {}), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: number) => api.delete(`/notifications/${id}`), onSuccess: refresh });
  return { markRead, markAllRead, remove };
}

export const useNotificationPreferences = () =>
  useQuery({ queryKey: [...KEY, 'preferences'], queryFn: () => api.get<NotificationPreferences>('/notifications/preferences') });

export function useSaveNotificationPreferences() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: Omit<NotificationPreferences, 'channels'>) => api.put<NotificationPreferences>('/notifications/preferences', p),
    onSuccess: (saved) => qc.setQueryData([...KEY, 'preferences'], saved),
  });
}
