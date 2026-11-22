import type { PaydaySummary, Period, SalaryDeductionItem, SalaryPaymentPlan, SalaryPlanResponse, SalaryScheduleView } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Next salary payment and its plan (server computes it from today's date in the app timezone). */
export function usePayday() {
  return useQuery({
    // Every mutation refreshes this key (App's mutation cache): any recorded transaction can change the plan.
    queryKey: ['payday'],
    queryFn: () => api.get<PaydaySummary>('/payday'),
  });
}

/** The salary plan of one month: schedule, deductions, recurring obligations and each payment. */
export function useSalaryPlan(period: Period) {
  return useQuery({
    queryKey: ['payday', 'plan', period.year, period.month],
    queryFn: () => api.get<SalaryPlanResponse>('/salary/plan', { year: period.year, month: period.month }),
    placeholderData: (previous) => previous,
  });
}

/**
 * Salary planner changes. Receipts and payments record ordinary income,
 * expenses, transfers and repayments, so every financial view is refreshed.
 */
export function useSalaryMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' && q.queryKey[0] !== 'config' });
  return {
    saveSchedule: useMutation({ mutationFn: (body: unknown) => api.put<SalaryScheduleView>('/salary/schedule', body), onSuccess: invalidate }),
    createDeduction: useMutation({ mutationFn: (body: unknown) => api.post<SalaryDeductionItem>('/salary/deductions', body), onSuccess: invalidate }),
    updateDeduction: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.put<SalaryDeductionItem>(`/salary/deductions/${id}`, body),
      onSuccess: invalidate,
    }),
    setDeductionActive: useMutation({
      mutationFn: ({ id, active }: { id: number; active: boolean }) => api.post<SalaryDeductionItem>(`/salary/deductions/${id}/status`, { active }),
      onSuccess: invalidate,
    }),
    deleteDeduction: useMutation({ mutationFn: (id: number) => api.delete(`/salary/deductions/${id}`), onSuccess: invalidate }),
    setDeductionAmount: useMutation({
      mutationFn: ({ id, dueDate, amount }: { id: number; dueDate: string; amount: string }) => api.put<SalaryDeductionItem>(`/salary/deductions/${id}/amounts/${dueDate}`, { amount }),
      onSuccess: invalidate,
    }),
    payDeduction: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<SalaryPaymentPlan>(`/salary/deductions/${id}/pay`, body),
      onSuccess: invalidate,
    }),
    undoDeduction: useMutation({
      mutationFn: ({ id, dueDate }: { id: number; dueDate: string }) => api.delete(`/salary/deductions/${id}/payments/${dueDate}`),
      onSuccess: invalidate,
    }),
    adjustPayment: useMutation({
      mutationFn: ({ date, body }: { date: string; body: unknown }) => api.put<SalaryPaymentPlan>(`/salary/payments/${date}`, body),
      onSuccess: invalidate,
    }),
    receive: useMutation({
      mutationFn: ({ date, body }: { date: string; body: unknown }) => api.post<SalaryPaymentPlan>(`/salary/payments/${date}/receive`, body),
      onSuccess: invalidate,
    }),
    postpone: useMutation({
      mutationFn: ({ date, key }: { date: string; key: string }) => api.post<SalaryPaymentPlan>(`/salary/payments/${date}/postpone`, { key }),
      onSuccess: invalidate,
    }),
    undoPostpone: useMutation({ mutationFn: (key: string) => api.delete(`/salary/postponements?key=${encodeURIComponent(key)}`), onSuccess: invalidate }),
    unlinkReceipt: useMutation({
      mutationFn: ({ date, incomeId }: { date: string; incomeId: number }) => api.delete<SalaryPaymentPlan>(`/salary/payments/${date}/receipts/${incomeId}`),
      onSuccess: invalidate,
    }),
    setRecurringIncluded: useMutation({
      mutationFn: ({ id, included }: { id: number; included: boolean }) => api.put(`/salary/recurring/${id}`, { included }),
      onSuccess: invalidate,
    }),
  };
}
