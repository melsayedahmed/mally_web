import type { GamificationSummary, LeaderboardResponse, LeaderboardVisibility, XpCategory, XpPage } from '@pfm/shared';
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
    staleTime: 20_000,
    refetchInterval: 120_000,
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

export function useSetVisibility() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (leaderboardVisibility: LeaderboardVisibility) => api.put('/gamification/settings', { leaderboardVisibility }),
    onSuccess: () => qc.invalidateQueries({ queryKey: gamificationKeys.all }),
  });
}

export function useAckLevelUp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/gamification/level-up/seen', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: gamificationKeys.summary }),
  });
}
