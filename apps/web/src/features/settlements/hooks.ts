import type { Period, SettlementDetail, SettlementOverview, SettlementPage } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { SETTLEMENT_CONFIG, type SettlementKind } from './config';

export function useSettlementList(kind: SettlementKind, query: Record<string, string | number | undefined>) {
  const { path } = SETTLEMENT_CONFIG[kind];
  return useQuery({
    queryKey: [path, 'list', query],
    queryFn: () => api.get<SettlementPage>(`/${path}`, query),
    placeholderData: keepPreviousData,
  });
}

export function useSettlementOverview(kind: SettlementKind, period: Period) {
  const { path } = SETTLEMENT_CONFIG[kind];
  return useQuery({
    queryKey: [path, 'summary', period.year, period.month],
    queryFn: () => api.get<SettlementOverview>(`/${path}/summary`, { year: period.year, month: period.month }),
    placeholderData: keepPreviousData,
  });
}

export function useSettlementDetail(kind: SettlementKind, id: number | null) {
  const { path } = SETTLEMENT_CONFIG[kind];
  return useQuery({
    queryKey: [path, 'detail', id],
    queryFn: () => api.get<SettlementDetail>(`/${path}/${id}`),
    enabled: id !== null,
  });
}

/** Every change moves wallet balances and the receivable/liability position. */
export function useSettlementMutations(kind: SettlementKind) {
  const { path } = SETTLEMENT_CONFIG[kind];
  const qc = useQueryClient();
  // A loan payment's interest and fees are an expense too.
  const invalidate = () =>
    Promise.all([path, 'wallets', 'dashboard', 'settings-statuses', 'expenses'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<SettlementDetail>(`/${path}`, body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<SettlementDetail>(`/${path}/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/${path}/${id}`), onSuccess: invalidate }),
    addRepayment: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<SettlementDetail>(`/${path}/${id}/repayments`, body),
      onSuccess: invalidate,
    }),
    updateRepayment: useMutation({
      mutationFn: ({ id, repaymentId, patch }: { id: number; repaymentId: number; patch: unknown }) =>
        api.patch<SettlementDetail>(`/${path}/${id}/repayments/${repaymentId}`, patch),
      onSuccess: invalidate,
    }),
    /** Installment loans: early settlement, and editing an installment nothing was paid on. */
    settle: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<SettlementDetail>(`/${path}/${id}/settle`, body),
      onSuccess: invalidate,
    }),
    priorInstallments: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<SettlementDetail>(`/${path}/${id}/prior-installments`, body),
      onSuccess: invalidate,
    }),
    editInstallment: useMutation({
      mutationFn: ({ id, installmentId, patch }: { id: number; installmentId: number; patch: unknown }) =>
        api.patch<SettlementDetail>(`/${path}/${id}/installments/${installmentId}`, patch),
      onSuccess: invalidate,
    }),
    removeRepayment: useMutation({
      mutationFn: ({ id, repaymentId }: { id: number; repaymentId: number }) => api.delete(`/${path}/${id}/repayments/${repaymentId}`),
      onSuccess: invalidate,
    }),
  };
}
