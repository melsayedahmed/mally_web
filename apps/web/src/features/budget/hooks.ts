import type { MonthlyBudget, Period } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useMonthlyBudget(period: Period) {
  return useQuery({
    queryKey: ['budgets', period.year, period.month],
    queryFn: () => api.get<MonthlyBudget>('/budgets', { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}

/** A budget change affects the budget screen, dashboard, expense summaries and category data. */
export function useSetBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ categoryId, ...body }: { categoryId: number; year: number; month: number; scope: 'default' | 'month'; amount: string | null }) =>
      api.put<MonthlyBudget>(`/budgets/${categoryId}`, body),
    onSuccess: () => Promise.all(['budgets', 'dashboard', 'expenses', 'categories'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
}
