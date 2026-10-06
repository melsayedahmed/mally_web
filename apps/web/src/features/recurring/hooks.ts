import type { RecurringDetail, RecurringItem, RecurringStatus } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export const RECURRING_KEY = 'recurring';

export function useRecurringList(status?: RecurringStatus) {
  return useQuery({
    queryKey: [RECURRING_KEY, 'list', status ?? 'all'],
    queryFn: () => api.get<RecurringItem[]>('/recurring-transactions', { status }),
  });
}

export function useRecurringDetail(id: number | null) {
  return useQuery({
    queryKey: [RECURRING_KEY, 'detail', id],
    queryFn: () => api.get<RecurringDetail>(`/recurring-transactions/${id}`),
    enabled: id !== null,
  });
}

/**
 * Any change may create transactions on the server (a schedule due today,
 * a confirmed occurrence), so every financial view is refreshed.
 */
export function useRecurringMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' && q.queryKey[0] !== 'config' });
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<RecurringDetail>('/recurring-transactions', body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<RecurringDetail>(`/recurring-transactions/${id}`, patch),
      onSuccess: invalidate,
    }),
    action: useMutation({
      mutationFn: ({ id, action }: { id: number; action: 'pause' | 'resume' | 'end' | 'skip-next' }) =>
        api.post<RecurringDetail>(`/recurring-transactions/${id}/${action}`, {}),
      onSuccess: invalidate,
    }),
    occurrence: useMutation({
      mutationFn: ({ id, action }: { id: number; action: 'confirm' | 'skip' }) => api.post<RecurringDetail>(`/recurring-transactions/occurrences/${id}/${action}`, {}),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/recurring-transactions/${id}`), onSuccess: invalidate }),
  };
}
