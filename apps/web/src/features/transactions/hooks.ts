import type { ExpenseSummary, IncomeSummary, Period, TransactionPage } from '@pfm/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { ReportViewParams } from '../reports/hooks';
import { TX_CONFIG, type TxKind, type TxRow } from './config';

export type TxQuery = Record<string, string | number | undefined>;

export function useTxList(kind: TxKind, query: TxQuery) {
  const { path } = TX_CONFIG[kind];
  return useQuery({
    queryKey: [path, 'list', query],
    queryFn: () => api.get<TransactionPage<TxRow>>(`/${path}`, query),
    placeholderData: keepPreviousData,
  });
}

/**
 * The same list and filters, page after page («عرض المزيد») — the phone layout.
 * Under the same `path` key, so every change that refreshes the table refreshes this too.
 */
export function useTxInfiniteList(kind: TxKind, query: TxQuery, enabled = true) {
  const { path } = TX_CONFIG[kind];
  return useInfiniteQuery({
    queryKey: [path, 'infinite', query],
    queryFn: ({ pageParam }) => api.get<TransactionPage<TxRow>>(`/${path}`, { ...query, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useIncomeSummary(period: Period, view: ReportViewParams = {}) {
  return useQuery({
    queryKey: ['income', 'summary', period.year, period.month, view],
    queryFn: () => api.get<IncomeSummary>('/income/summary', { year: period.year, month: period.month, ...view }),
    placeholderData: keepPreviousData,
  });
}

export function useExpenseSummary(period: Period, view: ReportViewParams = {}) {
  return useQuery({
    queryKey: ['expenses', 'summary', period.year, period.month, view],
    queryFn: () => api.get<ExpenseSummary>('/expenses/summary', { year: period.year, month: period.month, ...view }),
    placeholderData: keepPreviousData,
  });
}

/**
 * Create / edit / delete. Every figure that depends on transactions is
 * recomputed by the API at read time, so we refresh all of them: lists,
 * summaries, dashboard, wallet balances and master-data usage counts.
 */
export function useTxMutations(kind: TxKind) {
  const { path, refResource } = TX_CONFIG[kind];
  const qc = useQueryClient();
  const invalidate = () =>
    Promise.all(
      [path, 'dashboard', 'reports', 'wallets', refResource, 'settings-statuses'].map((key) => qc.invalidateQueries({ queryKey: [key] })),
    );

  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<TxRow>(`/${path}`, body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<TxRow>(`/${path}/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/${path}/${id}`), onSuccess: invalidate }),
  };
}
