import type { LifeEntryInput, LifeEntryUpdate, LifeEventAction, LifeEventCreate, LifeEventDetail, LifeEventUpdate, LifeEventsOverview, LifeItemInput, LifeItemOrder, LifePlanInput } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useMyBilling } from '../billing/hooks';

/** The planner is Pro: Free accounts never call it (the server refuses them too). */
export function useLifeEventsAccess() {
  const billing = useMyBilling();
  return { loading: billing.isLoading, pro: billing.data?.plan === 'pro', error: billing.isError, refetch: billing.refetch };
}

export const useLifeEvents = (enabled: boolean) => useQuery({ queryKey: ['life-events'], queryFn: () => api.get<LifeEventsOverview>('/life-events'), enabled });

export const useLifeEvent = (id: number | null) => useQuery({ queryKey: ['life-events', id], queryFn: () => api.get<LifeEventDetail>(`/life-events/${id}`), enabled: id !== null });

/**
 * Planning changes reload the planner and the calendar; an entry may have
 * created a real transfer or expense, so wallets, transactions and reports
 * reload with it.
 */
export function useLifeEventMutations() {
  const qc = useQueryClient();
  const onSuccess = () => Promise.all(['life-events', 'calendar'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const onMoney = () => Promise.all(['life-events', 'calendar', 'wallets', 'transfers', 'expenses', 'dashboard', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const base = (id: number) => `/life-events/${id}`;
  return {
    create: useMutation({ mutationFn: (v: LifeEventCreate) => api.post<LifeEventDetail>('/life-events', v), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...v }: LifeEventUpdate & { id: number }) => api.put<LifeEventDetail>(base(id), v), onSuccess }),
    setStatus: useMutation({ mutationFn: ({ id, action }: { id: number; action: LifeEventAction }) => api.post<LifeEventDetail>(`${base(id)}/status`, { action }), onSuccess }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(base(id)), onSuccess }),
    saveItem: useMutation({
      mutationFn: ({ id, itemId, ...v }: LifeItemInput & { id: number; itemId?: number }) => (itemId ? api.put<LifeEventDetail>(`${base(id)}/items/${itemId}`, v) : api.post<LifeEventDetail>(`${base(id)}/items`, v)),
      onSuccess,
    }),
    // Shown in the new order at once; back to the saved order if the server refuses it.
    reorderItems: useMutation({
      mutationFn: ({ id, ...v }: LifeItemOrder & { id: number }) => api.put<LifeEventDetail>(`${base(id)}/items/order`, v),
      onMutate: async ({ id, ids }) => {
        await qc.cancelQueries({ queryKey: ['life-events', id] });
        const previous = qc.getQueryData<LifeEventDetail>(['life-events', id]);
        if (previous) qc.setQueryData<LifeEventDetail>(['life-events', id], { ...previous, items: ids.map((x) => previous.items.find((i) => i.id === x)!).filter(Boolean) });
        return { previous };
      },
      onError: (_e, { id }, context) => {
        if (context?.previous) qc.setQueryData(['life-events', id], context.previous);
      },
      onSuccess: (detail, { id }) => qc.setQueryData(['life-events', id], detail),
    }),
    removeItem: useMutation({ mutationFn: ({ id, itemId }: { id: number; itemId: number }) => api.delete<LifeEventDetail>(`${base(id)}/items/${itemId}`), onSuccess }),
    savePlan: useMutation({
      mutationFn: ({ id, planId, ...v }: LifePlanInput & { id: number; planId?: number }) => (planId ? api.put<LifeEventDetail>(`${base(id)}/plans/${planId}`, v) : api.post<LifeEventDetail>(`${base(id)}/plans`, v)),
      onSuccess,
    }),
    activatePlan: useMutation({ mutationFn: ({ id, planId }: { id: number; planId: number }) => api.post<LifeEventDetail>(`${base(id)}/plans/${planId}/activate`, {}), onSuccess }),
    removePlan: useMutation({ mutationFn: ({ id, planId }: { id: number; planId: number }) => api.delete<LifeEventDetail>(`${base(id)}/plans/${planId}`), onSuccess }),
    addEntry: useMutation({ mutationFn: ({ id, ...v }: LifeEntryInput & { id: number }) => api.post<LifeEventDetail>(`${base(id)}/entries`, v), onSuccess: onMoney }),
    // A correction changes no wallet: the planner (both occasions when it moves) and the calendar reload.
    updateEntry: useMutation({
      mutationFn: ({ id, entryId, ...v }: LifeEntryUpdate & { id: number; entryId: number }) => api.put<LifeEventDetail>(`${base(id)}/entries/${entryId}`, v),
      onSuccess,
    }),
    removeEntry: useMutation({ mutationFn: ({ id, entryId }: { id: number; entryId: number }) => api.delete<LifeEventDetail>(`${base(id)}/entries/${entryId}`), onSuccess: onMoney }),
  };
}
