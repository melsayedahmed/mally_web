import type { TransactionPage, TransferListItem } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useTransfers(query: Record<string, string | number | undefined>) {
  return useQuery({
    queryKey: ['transfers', query],
    queryFn: () => api.get<TransactionPage<TransferListItem>>('/transfers', query),
    placeholderData: keepPreviousData,
  });
}

/** Transfers change two wallet balances (and statements); a fee also adds an expense. */
export function useTransferMutations() {
  const qc = useQueryClient();
  const invalidate = () => Promise.all(['transfers', 'wallets', 'dashboard', 'expenses', 'budgets', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<TransferListItem>('/transfers', body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<TransferListItem>(`/transfers/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/transfers/${id}`), onSuccess: invalidate }),
  };
}
