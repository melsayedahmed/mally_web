import type { AssociationDetail, AssociationListItem, MonthlyObligations, Period } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useAssociations() {
  return useQuery({ queryKey: ['associations', 'list'], queryFn: () => api.get<AssociationListItem[]>('/associations') });
}

export function useAssociationDetail(id: number | null) {
  return useQuery({
    queryKey: ['associations', 'detail', id],
    queryFn: () => api.get<AssociationDetail>(`/associations/${id}`),
    enabled: id !== null,
  });
}

export function useObligations(period: Period) {
  return useQuery({
    queryKey: ['associations', 'obligations', period.year, period.month],
    queryFn: () => api.get<MonthlyObligations>('/associations/obligations', { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}

/** Payments create/change expenses under "جمعيات", so expenses, budgets, wallets and the dashboard refresh too. */
export function useAssociationMutations() {
  const qc = useQueryClient();
  const invalidate = () =>
    Promise.all(['associations', 'expenses', 'income', 'budgets', 'wallets', 'dashboard', 'reports', 'settings-statuses', 'payday'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<AssociationDetail>('/associations', body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<AssociationDetail>(`/associations/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/associations/${id}`), onSuccess: invalidate }),
    pay: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<AssociationDetail>(`/associations/${id}/payments`, body),
      onSuccess: invalidate,
    }),
    updatePayment: useMutation({
      mutationFn: ({ id, paymentId, patch }: { id: number; paymentId: number; patch: unknown }) =>
        api.patch<AssociationDetail>(`/associations/${id}/payments/${paymentId}`, patch),
      onSuccess: invalidate,
    }),
    /** التراجع عن دفعة: the payment stays in the history, its expense leaves the ledger and the wallet gets the amount back. */
    reversePayment: useMutation({
      mutationFn: ({ id, paymentId, body }: { id: number; paymentId: number; body: unknown }) =>
        api.post<AssociationDetail>(`/associations/${id}/payments/${paymentId}/reverse`, body),
      onSuccess: invalidate,
    }),
    removePayment: useMutation({
      mutationFn: ({ id, paymentId }: { id: number; paymentId: number }) => api.delete(`/associations/${id}/payments/${paymentId}`),
      onSuccess: invalidate,
    }),
    /** استلام الجمعية: income of the amount received, into a wallet (refreshes income, wallets, dashboard and reports). */
    receivePayout: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<AssociationDetail>(`/associations/${id}/payouts`, body),
      onSuccess: invalidate,
    }),
    /** Collect one turn (one share's pot), in full or in part: income of the amount received, into a wallet. */
    collectTurn: useMutation({
      mutationFn: ({ id, turnId, body }: { id: number; turnId: number; body: unknown }) =>
        api.post<AssociationDetail>(`/associations/${id}/turns/${turnId}/collect`, body),
      onSuccess: invalidate,
    }),
    removePayout: useMutation({
      mutationFn: ({ id, payoutId }: { id: number; payoutId: number }) => api.delete(`/associations/${id}/payouts/${payoutId}`),
      onSuccess: invalidate,
    }),
  };
}
