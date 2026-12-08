import type { ExpenseRefund, ExpenseRefunds } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** An expense's refunds, with what is left to refund. */
export function useRefunds(expenseId: number) {
  return useQuery({ queryKey: ['refunds', expenseId], queryFn: () => api.get<ExpenseRefunds>(`/expenses/${expenseId}/refunds`) });
}

/** Record or remove a refund: balances, spending, budgets and reports all change, so they are refreshed. */
export function useRefundMutations(expenseId: number) {
  const qc = useQueryClient();
  const invalidate = () => Promise.all(['refunds', 'expenses', 'dashboard', 'reports', 'wallets', 'budgets', 'categories', 'settings-statuses'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<ExpenseRefund>(`/expenses/${expenseId}/refunds`, body), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/refunds/${id}`), onSuccess: invalidate }),
  };
}
