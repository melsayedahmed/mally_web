import type {
  ActivityItem,
  AdminOverview,
  AdminAnnouncement,
  AdminRange,
  AdminSystemStatus,
  AdminUserDetail,
  AnnouncementInput,
  AdminUserList,
  FeatureUsage,
  HistoryRange,
  MonitoringHistory,
  MonitoringThresholds,
  MonitoringThresholdsUpdate,
  MonthlyActivityPoint,
  UserGrowth,
  WealthHistory,
} from '@pfm/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

const STALE = 30_000;

export const useAdminOverview = () => useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.get<AdminOverview>('/admin/overview'), staleTime: STALE });

export const useUserGrowth = (range: AdminRange) =>
  useQuery({
    queryKey: ['admin', 'growth', range],
    queryFn: () => api.get<UserGrowth>('/admin/analytics/user-growth', { range }),
    staleTime: STALE,
    placeholderData: keepPreviousData,
  });

export const useMonthlyActivity = () =>
  useQuery({ queryKey: ['admin', 'monthly'], queryFn: () => api.get<MonthlyActivityPoint[]>('/admin/analytics/monthly-activity'), staleTime: STALE });

export const useWealthHistory = (range: AdminRange) =>
  useQuery({
    queryKey: ['admin', 'wealth', range],
    queryFn: () => api.get<WealthHistory>('/admin/analytics/wealth-history', { range }),
    staleTime: STALE,
    placeholderData: keepPreviousData,
  });

export const useFeatureUsage = () =>
  useQuery({ queryKey: ['admin', 'features'], queryFn: () => api.get<FeatureUsage[]>('/admin/analytics/features'), staleTime: STALE });

/** Newest first, loaded page by page (cursor = last id). */
export const useActivity = (pageSize = 20) =>
  useInfiniteQuery({
    queryKey: ['admin', 'activity', pageSize],
    queryFn: ({ pageParam }) => api.get<ActivityItem[]>('/admin/activity', { limit: pageSize, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === pageSize ? last[last.length - 1]!.id : undefined),
    staleTime: STALE,
  });

export interface UserFilters {
  search: string;
  role: '' | 'user' | 'admin';
  status: '' | 'active' | 'suspended';
  activity: '' | 'active' | 'inactive';
  sort: 'newest' | 'oldest' | 'last_active';
  page: number;
  pageSize?: number;
}

export const useAdminUsers = (f: UserFilters) =>
  useQuery({
    queryKey: ['admin', 'users', f],
    queryFn: () => api.get<AdminUserList>('/admin/users', { ...f, pageSize: f.pageSize ?? 25 }),
    placeholderData: keepPreviousData,
  });

export const useAdminUser = (id: number) =>
  useQuery({ queryKey: ['admin', 'user', id], queryFn: () => api.get<AdminUserDetail>(`/admin/users/${id}`), enabled: Number.isInteger(id) && id > 0 });

/** Operational status (jobs, queues, configuration flags, schema). */
/** The status page; refreshEveryMs (or false) is the auto-refresh the administrator chose. */
export const useAdminSystem = (refreshEveryMs: number | false = false) =>
  useQuery({
    queryKey: ['admin', 'system'],
    queryFn: () => api.get<AdminSystemStatus>('/admin/system'),
    staleTime: STALE,
    refetchInterval: refreshEveryMs,
    // Only while the page is visible: a background tab never polls.
    refetchIntervalInBackground: false,
  });

/** The status page's history (host, database, requests) for one range; refreshed at most every 5 minutes (it is sampled every 5). */
export const useAdminSystemHistory = (range: HistoryRange, enabled: boolean, refreshEveryMs: number | false = false) =>
  useQuery({
    queryKey: ['admin', 'system', 'history', range],
    queryFn: () => api.get<MonitoringHistory>(`/admin/system/history?range=${range}`),
    staleTime: 60_000,
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: refreshEveryMs === false || refreshEveryMs === 0 ? false : Math.max(refreshEveryMs, 300_000),
    refetchIntervalInBackground: false,
  });

/** Change some alert thresholds; the status is read again with them. */
export function useUpdateThresholds() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MonitoringThresholdsUpdate) => api.put<MonitoringThresholds>('/admin/system/thresholds', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'system'] }),
  });
}

export const useAdminAnnouncements = () => useQuery({ queryKey: ['admin', 'announcements'], queryFn: () => api.get<AdminAnnouncement[]>('/admin/announcements') });

/** Admin actions: every one is a real API call, re-checked (role, target) on the server. */
export function useAdminMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin'] });
  return {
    setStatus: useMutation({
      mutationFn: ({ id, status }: { id: number; status: 'active' | 'suspended' }) => api.post<AdminUserDetail>(`/admin/users/${id}/status`, { status }),
      onSuccess: refresh,
    }),
    announce: useMutation({
      mutationFn: (body: AnnouncementInput) => api.post<{ id: number; delivered: number }>('/admin/announcements', body),
      onSuccess: refresh,
    }),
  };
}
