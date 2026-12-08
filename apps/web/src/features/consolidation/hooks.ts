import type { ConsolidationPreview, ConsolidationUndoResult, WalletConsolidation } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Every merge of the account (undone ones too: their record stays). */
export function useConsolidations() {
  return useQuery({ queryKey: ['consolidations'], queryFn: () => api.get<WalletConsolidation[]>('/wallets/consolidations') });
}

/**
 * Preview (reads only), confirm and undo. A merge or its undo moves balances, settings and instruments, and every
 * screen shows some of them: everything is refreshed.
 */
export function useConsolidationMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries();
  return {
    preview: useMutation({ mutationFn: (body: unknown) => api.post<ConsolidationPreview>('/wallets/consolidations/preview', body) }),
    confirm: useMutation({ mutationFn: (body: unknown) => api.post<WalletConsolidation>('/wallets/consolidations/confirm', body), onSuccess: refresh }),
    undo: useMutation({ mutationFn: (id: number) => api.post<ConsolidationUndoResult>(`/wallets/consolidations/${id}/undo`, {}), onSuccess: refresh }),
  };
}
