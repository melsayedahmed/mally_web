import type { CreditCardDetail, CreditCardStatementDetail, CreditCardsOverview } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export const CARDS_KEY = 'credit-cards';

export const useCreditCards = () => useQuery({ queryKey: [CARDS_KEY, 'overview'], queryFn: () => api.get<CreditCardsOverview>('/credit-cards') });

export const useCreditCard = (id: number) => useQuery({ queryKey: [CARDS_KEY, 'card', id], queryFn: () => api.get<CreditCardDetail>(`/credit-cards/${id}`) });

export const useCardStatement = (cardId: number, statementId: number | null) =>
  useQuery({
    queryKey: [CARDS_KEY, 'statement', cardId, statementId],
    queryFn: () => api.get<CreditCardStatementDetail>(`/credit-cards/${cardId}/statements/${statementId}`),
    enabled: statementId !== null,
  });

/**
 * Card changes record ordinary expenses and transfers, so every financial
 * view (wallets, budgets, reports, dashboard, salary plan) is refreshed.
 */
export function useCardMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' && q.queryKey[0] !== 'config' });
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<CreditCardDetail>('/credit-cards', body), onSuccess: invalidate }),
    update: useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.put<CreditCardDetail>(`/credit-cards/${id}`, body), onSuccess: invalidate }),
    setStatus: useMutation({
      mutationFn: ({ id, status }: { id: number; status: string }) => api.post<CreditCardDetail>(`/credit-cards/${id}/status`, { status }),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/credit-cards/${id}`), onSuccess: invalidate }),
    purchase: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<{ card: CreditCardDetail; expenseId: number; overLimit: boolean }>(`/credit-cards/${id}/purchases`, body),
      onSuccess: invalidate,
    }),
    removePurchase: useMutation({
      mutationFn: ({ id, expenseId }: { id: number; expenseId: number }) => api.delete<CreditCardDetail>(`/credit-cards/${id}/purchases/${expenseId}`),
      onSuccess: invalidate,
    }),
    repay: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<{ card: CreditCardDetail; transferId: number }>(`/credit-cards/${id}/repayments`, body),
      onSuccess: invalidate,
    }),
    removeRepayment: useMutation({
      mutationFn: ({ id, transferId }: { id: number; transferId: number }) => api.delete<CreditCardDetail>(`/credit-cards/${id}/repayments/${transferId}`),
      onSuccess: invalidate,
    }),
  };
}
