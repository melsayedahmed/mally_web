import {
  type AppLanguage,
  type ExpenseCategoryListItem,
  type IncomeSourceListItem,
  type STATUS_CATALOG,
  type Settings,
  type StatusCount,
  type WalletListItem,
  t,
} from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { applyLanguage } from '../../lib/locale';

/**
 * Change the interface language: saved with the account first, then the page
 * reloads in it (Settings → اللغة والعملات and the phone's «المزيد» screen).
 */
export function useSaveLanguage() {
  const toast = useToast();
  return useMutation({
    mutationFn: (language: AppLanguage) => api.patch<Settings>('/settings', { language }),
    onSuccess: (s) => applyLanguage(s.language),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ، حاول مرة أخرى')),
  });
}

/** Master-data resources share one API shape: list / create / patch / delete. */
export type MasterResource = 'categories' | 'wallets' | 'income-sources';

export interface MasterRowMap {
  categories: ExpenseCategoryListItem;
  wallets: WalletListItem;
  'income-sources': IncomeSourceListItem;
}

export function useMasterList<R extends MasterResource>(resource: R) {
  return useQuery({
    queryKey: [resource],
    queryFn: () => api.get<MasterRowMap[R][]>(`/${resource}`),
  });
}

/**
 * Mutations for one resource. Any change can affect balances, budgets and
 * reports, so dashboards and the status overview are refreshed too.
 */
export function useMasterMutations<R extends MasterResource>(resource: R) {
  const qc = useQueryClient();
  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: [resource] }),
      qc.invalidateQueries({ queryKey: ['dashboard'] }),
      qc.invalidateQueries({ queryKey: ['settings-statuses'] }),
      // A wallet in a new currency adds it to the reports' currencies.
      ...(resource === 'wallets' ? [qc.invalidateQueries({ queryKey: ['currencies'] })] : []),
    ]);

  return {
    create: useMutation({
      mutationFn: (input: unknown) => api.post<MasterRowMap[R]>(`/${resource}`, input),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<MasterRowMap[R]>(`/${resource}/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: number) => api.delete(`/${resource}/${id}`),
      onSuccess: invalidate,
    }),
  };
}

/**
 * A category's subcategories (each answer is the category with all of them). Budgets, the expense lists and the
 * reports show them, so those are refreshed too.
 */
export function useSubcategoryMutations() {
  const qc = useQueryClient();
  const invalidate = () =>
    Promise.all(['categories', 'dashboard', 'budgets', 'expenses', 'budget'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({
      mutationFn: ({ categoryId, input }: { categoryId: number; input: unknown }) => api.post<ExpenseCategoryListItem>(`/categories/${categoryId}/subcategories`, input),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<ExpenseCategoryListItem>(`/subcategories/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: number) => api.delete<ExpenseCategoryListItem>(`/subcategories/${id}`),
      onSuccess: invalidate,
    }),
  };
}

export interface StatusOverview {
  catalog: typeof STATUS_CATALOG;
  counts: StatusCount[];
}

export function useStatusOverview() {
  return useQuery({
    queryKey: ['settings-statuses'],
    queryFn: () => api.get<StatusOverview>('/settings/statuses'),
  });
}
