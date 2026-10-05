import type {
  ActivityItem,
  AdminOverview,
  AdminRange,
  AdminUserDetail,
  AdminUserList,
  FeatureUsage,
  MonthlyActivityPoint,
  UserGrowth,
  WealthHistory,
} from '@pfm/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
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
}

export const useAdminUsers = (f: UserFilters) =>
  useQuery({
    queryKey: ['admin', 'users', f],
    queryFn: () => api.get<AdminUserList>('/admin/users', { ...f, pageSize: 20 }),
    placeholderData: keepPreviousData,
  });

export const useAdminUser = (id: number) =>
  useQuery({ queryKey: ['admin', 'user', id], queryFn: () => api.get<AdminUserDetail>(`/admin/users/${id}`), enabled: Number.isInteger(id) && id > 0 });
