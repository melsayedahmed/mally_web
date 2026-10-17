import type { ExpenseListItem, TransactionPage, ZakatCalculationItem, ZakatOverview, ZakatPaymentItem, ZakatResult, ZakatSettings } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useZakat() {
  return useQuery({ queryKey: ['zakat', 'overview'], queryFn: () => api.get<ZakatOverview>('/zakat') });
}

/** Read-only calculation for the chosen date and confirmations (nothing is saved). */
export function useZakatPreview(query: Record<string, string | undefined>) {
  return useQuery({ queryKey: ['zakat', 'preview', query], queryFn: () => api.get<ZakatResult>('/zakat/preview', query), placeholderData: keepPreviousData });
}

export function useZakatCalculation(id: number | null) {
  return useQuery({ queryKey: ['zakat', 'calculation', id], queryFn: () => api.get<ZakatCalculationItem>(`/zakat/calculations/${id}`), enabled: id !== null });
}

/** Recent expenses, to link a payment to one already recorded (so it is counted once). */
export function useRecentExpenses(enabled: boolean) {
  return useQuery({
    queryKey: ['expenses', 'list', { pageSize: 100, zakatLink: true }],
    queryFn: () => api.get<TransactionPage<ExpenseListItem>>('/expenses', { pageSize: 100 }),
    enabled,
  });
}

/** Zakat changes only zakat records: no wallet, expense or report query is refreshed. */
export function useZakatMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['zakat'] });
  return {
    saveSettings: useMutation({ mutationFn: (body: unknown) => api.put<ZakatSettings>('/zakat/settings', body), onSuccess: invalidate }),
    saveCalculation: useMutation({ mutationFn: (body: unknown) => api.post<ZakatCalculationItem>('/zakat/calculations', body), onSuccess: invalidate }),
    deleteCalculation: useMutation({ mutationFn: (id: number) => api.delete(`/zakat/calculations/${id}`), onSuccess: invalidate }),
    createPayment: useMutation({ mutationFn: (body: unknown) => api.post<ZakatPaymentItem>('/zakat/payments', body), onSuccess: invalidate }),
    updatePayment: useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.patch<ZakatPaymentItem>(`/zakat/payments/${id}`, body), onSuccess: invalidate }),
    deletePayment: useMutation({ mutationFn: (id: number) => api.delete(`/zakat/payments/${id}`), onSuccess: invalidate }),
  };
}
