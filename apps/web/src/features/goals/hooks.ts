import type { GoalAction, GoalCreate, GoalDetail, GoalEntryInput, GoalsOverview, GoalUpdate } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export const useGoals = () => useQuery({ queryKey: ['goals'], queryFn: () => api.get<GoalsOverview>('/goals') });

export const useGoal = (id: number | null) => useQuery({ queryKey: ['goals', id], queryFn: () => api.get<GoalDetail>(`/goals/${id}`), enabled: id !== null });

/** An entry with a wallet is a transfer: the wallets, transfers, calendar and dashboard reload with the goals. */
export function useGoalMutations() {
  const qc = useQueryClient();
  const onSuccess = () => Promise.all(['goals', 'calendar'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const onMoney = () => Promise.all(['goals', 'calendar', 'wallets', 'transfers', 'dashboard', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (v: GoalCreate) => api.post<GoalDetail>('/goals', v), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...v }: GoalUpdate & { id: number }) => api.put<GoalDetail>(`/goals/${id}`, v), onSuccess }),
    setStatus: useMutation({ mutationFn: ({ id, action }: { id: number; action: GoalAction }) => api.post<GoalDetail>(`/goals/${id}/status`, { action }), onSuccess }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/goals/${id}`), onSuccess }),
    addEntry: useMutation({ mutationFn: ({ id, ...v }: GoalEntryInput & { id: number }) => api.post<GoalDetail>(`/goals/${id}/entries`, v), onSuccess: onMoney }),
    removeEntry: useMutation({ mutationFn: ({ id, entryId }: { id: number; entryId: number }) => api.delete<GoalDetail>(`/goals/${id}/entries/${entryId}`), onSuccess: onMoney }),
  };
}
