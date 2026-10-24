import type {
  CreditCardDeletePreview,
  CreditCardDeleteResult,
  CreditCardDetail,
  CreditCardStatementDetail,
  CreditCardsOverview,
  InstallmentDeletePreview,
  InstallmentPlanCreated,
  InstallmentPlanDetail,
  InstallmentSettlementPreview,
  InstallmentsOverview,
  PlanPreview,
  InstallmentPurchaseDeleted,
  InstallmentDownPaymentUndoPreview,
} from '@pfm/shared';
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
    remove: useMutation({ mutationFn: (id: number) => api.delete<CreditCardDeleteResult>(`/credit-cards/${id}`), onSuccess: invalidate }),
    restore: useMutation({ mutationFn: (id: number) => api.post<CreditCardDetail>(`/credit-cards/${id}/restore`, {}), onSuccess: invalidate }),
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
    /** التراجع عن سداد: the payment stays in the history; the wallet gets it back and the card owes it again. */
    reverseRepayment: useMutation({
      mutationFn: ({ id, transferId, body }: { id: number; transferId: number; body: unknown }) =>
        api.post<CreditCardDetail>(`/credit-cards/${id}/repayments/${transferId}/reverse`, body),
      onSuccess: invalidate,
    }),
    removeRepayment: useMutation({
      mutationFn: ({ id, transferId }: { id: number; transferId: number }) => api.delete<CreditCardDetail>(`/credit-cards/${id}/repayments/${transferId}`),
      onSuccess: invalidate,
    }),
  };
}

// ---------------------------------------------------------------- installment plans

export interface InstallmentFilters {
  cardId?: number;
  status?: string;
  minCount?: number;
  maxCount?: number;
  dueFrom?: string;
  dueTo?: string;
}

const query = (f: InstallmentFilters) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '' && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const useInstallmentPlans = (f: InstallmentFilters = {}) =>
  useQuery({ queryKey: [CARDS_KEY, 'installments', f], queryFn: () => api.get<InstallmentsOverview>(`/credit-cards/installments${query(f)}`) });

export const useInstallmentPlan = (id: number) =>
  useQuery({ queryKey: [CARDS_KEY, 'installment', id], queryFn: () => api.get<InstallmentPlanDetail>(`/credit-cards/installments/${id}`) });

export interface PlanPreviewResult {
  preview: PlanPreview;
  available: string;
  availableAfter: string;
  overLimit: boolean;
  overLimitPolicy: 'block' | 'warn';
}

/** The server's calculation of a plan before it is saved (only for a complete, valid form). */
export const useInstallmentPreview = (cardId: number | null, body: unknown, enabled: boolean) =>
  useQuery({
    queryKey: [CARDS_KEY, 'installment-preview', cardId, body],
    queryFn: () => api.post<PlanPreviewResult>(`/credit-cards/${cardId}/installments/preview`, body),
    enabled: enabled && cardId !== null,
    retry: false,
    staleTime: 30_000,
  });

export const useSettlementPreview = (planId: number, body: unknown, enabled: boolean) =>
  useQuery({
    queryKey: [CARDS_KEY, 'settle-preview', planId, body],
    queryFn: () => api.post<InstallmentSettlementPreview>(`/credit-cards/installments/${planId}/settle/preview`, body),
    enabled,
    retry: false,
  });

/** What deleting a purchase would reverse, or why it can't (always fresh: payments may have changed). */
/** What deleting a card will do (read fresh each time the dialog opens). */
export const useCardDeletePreview = (cardId: number) =>
  useQuery({
    queryKey: [CARDS_KEY, 'card-delete-preview', cardId],
    queryFn: () => api.get<CreditCardDeletePreview>(`/credit-cards/${cardId}/delete-preview`),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

export const useDeletePreview = (planId: number) =>
  useQuery({
    queryKey: [CARDS_KEY, 'delete-preview', planId],
    queryFn: () => api.get<InstallmentDeletePreview>(`/credit-cards/installments/${planId}/delete-preview`),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

/** What undoing the down payment would do, or why it can't (always fresh). */
export const useDownPaymentUndoPreview = (planId: number) =>
  useQuery({
    queryKey: [CARDS_KEY, 'down-payment-undo', planId],
    queryFn: () => api.get<InstallmentDownPaymentUndoPreview>(`/credit-cards/installments/${planId}/down-payment-undo`),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

/** Plans change the card's ledger (expenses, repayments), so every financial view is refreshed. */
export function useInstallmentMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' && q.queryKey[0] !== 'config' });
  return {
    create: useMutation({ mutationFn: ({ cardId, body }: { cardId: number; body: unknown }) => api.post<InstallmentPlanCreated>(`/credit-cards/${cardId}/installments`, body), onSuccess: invalidate }),
    update: useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.put<InstallmentPlanDetail>(`/credit-cards/installments/${id}`, body), onSuccess: invalidate }),
    reschedule: useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<InstallmentPlanDetail>(`/credit-cards/installments/${id}/reschedule`, body), onSuccess: invalidate }),
    settle: useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<InstallmentPlanDetail>(`/credit-cards/installments/${id}/settle`, body), onSuccess: invalidate }),
    cancel: useMutation({ mutationFn: ({ id, reason }: { id: number; reason: string }) => api.post<InstallmentPlanDetail>(`/credit-cards/installments/${id}/cancel`, { reason }), onSuccess: invalidate }),
    deletePurchase: useMutation({
      mutationFn: ({ id, reason }: { id: number; reason: string }) => api.post<InstallmentPurchaseDeleted>(`/credit-cards/installments/${id}/delete`, { reason }),
      // The plan no longer exists: drop its queries (no refetch of a deleted plan), refresh everything else.
      onSuccess: (res) => {
        qc.removeQueries({ queryKey: [CARDS_KEY, 'installment', res.planId] });
        return invalidate();
      },
    }),
    undoDownPayment: useMutation({
      mutationFn: ({ id, reason }: { id: number; reason: string }) => api.post<InstallmentPlanDetail>(`/credit-cards/installments/${id}/down-payment-undo`, { reason }),
      onSuccess: invalidate,
    }),
    moveLineDueDate: useMutation({
      mutationFn: ({ lineId, dueDate }: { lineId: number; dueDate: string }) => api.put<InstallmentPlanDetail>(`/credit-cards/installment-lines/${lineId}/due-date`, { dueDate }),
      onSuccess: invalidate,
    }),
    pay: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<{ plan: InstallmentPlanDetail; transferId: number }>(`/credit-cards/installments/${id}/pay`, body),
      onSuccess: invalidate,
    }),
    // One installment: pay it, mark it unpaid, correct / assign a payment, change its number.
    payLine: useMutation({ mutationFn: ({ lineId, body }: { lineId: number; body: unknown }) => api.post<InstallmentPlanDetail>(`/credit-cards/installment-lines/${lineId}/pay`, body), onSuccess: invalidate }),
    unpayLine: useMutation({ mutationFn: ({ lineId, reason }: { lineId: number; reason: string }) => api.post<InstallmentPlanDetail>(`/credit-cards/installment-lines/${lineId}/unpay`, { reason }), onSuccess: invalidate }),
    correctLinePayment: useMutation({
      mutationFn: ({ lineId, paymentId, body }: { lineId: number; paymentId: number; body: unknown }) =>
        api.post<InstallmentPlanDetail>(`/credit-cards/installment-lines/${lineId}/payments/${paymentId}/correct`, body),
      onSuccess: invalidate,
    }),
    assignLinePayment: useMutation({
      mutationFn: ({ lineId, transferId }: { lineId: number; transferId: number }) => api.post<InstallmentPlanDetail>(`/credit-cards/installment-lines/${lineId}/assign`, { transferId }),
      onSuccess: invalidate,
    }),
    renumberLine: useMutation({ mutationFn: ({ lineId, number }: { lineId: number; number: number }) => api.put<InstallmentPlanDetail>(`/credit-cards/installment-lines/${lineId}/number`, { number }), onSuccess: invalidate }),
  };
}
