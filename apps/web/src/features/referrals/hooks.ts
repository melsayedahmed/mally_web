import type { AdminReferralStats, MyReferrals, PaidLadderBackfill, ReferralLeaderboard } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

const MINE = ['referrals'] as const;
const ADMIN = ['admin', 'referrals'] as const;

/** The account's code, link, counts, progress, rewards and place (all computed by the server). */
export const useMyReferrals = () => useQuery({ queryKey: MINE, queryFn: () => api.get<MyReferrals>('/referrals') });
export const useReferralLeaderboard = () => useQuery({ queryKey: [...MINE, 'leaderboard'], queryFn: () => api.get<ReferralLeaderboard>('/referrals/leaderboard') });

export function useReferralSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (leaderboardHidden: boolean) => api.put('/referrals/settings', { leaderboardHidden }),
    onSuccess: () => qc.invalidateQueries({ queryKey: MINE }),
  });
}

export const useAdminReferrals = () => useQuery({ queryKey: ADMIN, queryFn: () => api.get<AdminReferralStats>('/admin/referrals') });
export const useLadderBackfill = () => useQuery({ queryKey: [...ADMIN, 'ladder-backfill'], queryFn: () => api.get<PaidLadderBackfill>('/admin/referrals/ladder-backfill') });
export function useReprocessReferrals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: number) => api.post<{ granted: number }>(`/admin/referrals/${userId}/reprocess`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
