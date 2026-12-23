import type { GamificationSummary, LeaderboardResponse, SavingsGoalsState, XpCategory, XpPage } from '@pfm/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Every successful mutation in the app refreshes these (see App.tsx MutationCache). */
export const gamificationKeys = {
  all: ['gamification'] as const,
  summary: ['gamification', 'summary'] as const,
  xp: (f: object) => ['gamification', 'xp', f] as const,
  leaderboard: (scope: string) => ['gamification', 'leaderboard', scope] as const,
};

export const useGamification = (enabled = true) =>
  useQuery({
    queryKey: gamificationKeys.summary,
    queryFn: () => api.get<GamificationSummary>('/gamification'),
    enabled,
    staleTime: 60_000,
    // Every saved change refreshes it (App.tsx); the poll only catches what changes without one (a new day's
    // challenges, another device), and only while the page is visible.
    refetchInterval: 600_000,
  });

export interface XpFilters {
  category: XpCategory | '';
  from: string;
  to: string;
}

export const useXpHistory = (f: XpFilters) =>
  useInfiniteQuery({
    queryKey: gamificationKeys.xp(f),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api.get<XpPage>('/gamification/xp', { category: f.category || undefined, from: f.from || undefined, to: f.to || undefined, before: pageParam, limit: 30 }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const useLeaderboard = (scope: 'all' | 'league') =>
  useQuery({ queryKey: gamificationKeys.leaderboard(scope), queryFn: () => api.get<LeaderboardResponse>('/gamification/leaderboard', { scope }) });

export function useAckLevelUp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/gamification/level-up/seen', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: gamificationKeys.summary }),
  });
}

/** The user's savings targets for challenges. */
export function useSaveSavingsGoals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { monthlySavingsTarget: string | null; emergencyFundTarget: string | null }) => api.put<SavingsGoalsState>('/gamification/goals', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: gamificationKeys.all }),
  });
}

/** Complete the review of a month (this month or last month). */
export function useCompleteMonthlyReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (period: { year: number; month: number }) => api.post<{ period: string; reviewedAt: string }>('/gamification/reviews/monthly', period),
    onSuccess: () => qc.invalidateQueries({ queryKey: gamificationKeys.all }),
  });
}
